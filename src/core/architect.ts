/**
 * `onecrew architect`: look at the import graph of a repository, write a plan, and run an approved plan.
 * inspect finds import cycles, layer violations and unreferenced files, each with files and lines. plan turns the
 * findings into steps and hashes them. apply refuses to run anything without that hash as the approval, so what was
 * approved is what runs; a step's own command (for example an agent dispatch) does the editing, and the verification
 * command runs after it.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.dev', '.next']);
const EXT = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

/** typeOnly: an `import type` or `export type` statement, which TypeScript erases, so it cannot close a cycle at run time. */
export interface Edge { from: string; to: string; line: number; typeOnly?: boolean }
export interface Graph { files: string[]; edges: Edge[] }
export interface Cycle { files: string[]; edges: Edge[] }
export interface Violation { from: string; to: string; line: number; rule: string }
export interface Findings { files: number; edges: number; cycles: Cycle[]; violations: Violation[]; unreferenced: string[] }

const posix = (p: string): string => p.split(sep).join('/');

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    // Agent worktrees are whole copies of the repository, not part of it.
    if (SKIP.has(name) || (name === 'worktrees' && basename(dir) === '.claude')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(root, p, out);
    else if (SOURCE.test(name)) out.push(posix(relative(root, p)));
  }
  return out.sort();
}

/** `import`/`export ... from`, bare `import 'x'`, `require('x')` and `import('x')` with a relative path. */
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"\n]*|\.{1,2})\1/g;

export function buildGraph(root: string): Graph {
  const files = walk(root);
  const known = new Set(files);
  const edges: Edge[] = [];
  for (const file of files) {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    lines.forEach((text, i) => {
      for (const m of text.matchAll(SPEC)) {
        const base = posix(join(dirname(file), m[2]!));
        const hit = EXT.map((e) => base + e).find((c) => known.has(c)) ?? (base.endsWith('.js') ? [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')].find((c) => known.has(c)) : undefined);
        if (hit && hit !== file) edges.push({ from: file, to: hit, line: i + 1, ...(m[0].startsWith('from') && typeOnlyStatement(lines, i, m.index ?? 0) ? { typeOnly: true } : {}) });
      }
    });
  }
  return { files, edges };
}

/** Whether the `from` at `lines[at]`, column `column`, ends a type-only `import type` or `export type` statement. A statement
 * may span lines (`import type {` ... `} from`), so its start is found by looking back, stopping at the end of the
 * statement before it. */
function typeOnlyStatement(lines: string[], at: number, column: number): boolean {
  for (let i = at; i >= 0 && i > at - 50; i--) {
    const text = (i === at ? lines[i]!.slice(0, column) : lines[i]!).trim();
    if (i < at && /[;}]$/.test(text)) return false;
    if (/^(?:import|export)\b/.test(text)) return /^(?:import|export)\s+type\b/.test(text);
  }
  return false;
}

/** Strongly connected components with more than one file over the run-time imports: each is a cycle, reported with the edges that close it. */
export function findCycles(g: Graph): Cycle[] {
  const runtime = g.edges.filter((e) => !e.typeOnly);
  const out = new Map<string, Edge[]>();
  for (const e of runtime) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const comps: string[][] = [];
  const visit = (v: string): void => {
    idx.set(v, index); low.set(v, index); index++;
    stack.push(v); on.add(v);
    for (const e of out.get(v) ?? []) {
      if (!idx.has(e.to)) { visit(e.to); low.set(v, Math.min(low.get(v)!, low.get(e.to)!)); }
      else if (on.has(e.to)) low.set(v, Math.min(low.get(v)!, idx.get(e.to)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do { w = stack.pop()!; on.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1) comps.push(comp.sort());
    }
  };
  for (const f of g.files) if (!idx.has(f)) visit(f);
  return comps.map((files) => ({ files, edges: runtime.filter((e) => files.includes(e.from) && files.includes(e.to)) })).sort((a, b) => a.files[0]!.localeCompare(b.files[0]!));
}

export interface Layer { name: string; paths: string[]; mayImport: string[] }

/** `.onecrew/architecture.json`: `{ "layers": [{ "name": "ui", "paths": ["src/ui/"], "mayImport": ["core"] }] }`. */
export function readLayers(root: string): Layer[] {
  const path = join(root, '.onecrew', 'architecture.json');
  if (!existsSync(path)) return [];
  let raw: { layers?: Layer[] };
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`.onecrew/architecture.json is not valid JSON: ${(e as Error).message}`); }
  for (const l of raw.layers ?? []) if (!l.name || !Array.isArray(l.paths) || !Array.isArray(l.mayImport)) throw new Error(`.onecrew/architecture.json: layer ${JSON.stringify(l.name)} needs name, paths and mayImport`);
  return raw.layers ?? [];
}

export function layerViolations(g: Graph, layers: Layer[]): Violation[] {
  const of = (f: string): Layer | undefined => layers.find((l) => l.paths.some((p) => f.startsWith(p)));
  const out: Violation[] = [];
  for (const e of g.edges) {
    const a = of(e.from);
    const b = of(e.to);
    if (a && b && a !== b && !a.mayImport.includes(b.name)) out.push({ from: e.from, to: e.to, line: e.line, rule: `${a.name} may not import ${b.name}` });
  }
  return out;
}

/** Files nothing imports. Entry points, tests and scripts are expected to be unreferenced, so they are left out. */
export function unreferenced(g: Graph): string[] {
  const used = new Set(g.edges.map((e) => e.to));
  return g.files.filter((f) => !used.has(f) && !/^(test|tests|scripts|bin|website|\.)\b/.test(f) && !/(\.test\.|\.spec\.|main\.|cli\.|entry\.)/.test(f));
}

export function inspect(root: string): Findings {
  const g = buildGraph(root);
  return { files: g.files.length, edges: g.edges.length, cycles: findCycles(g), violations: layerViolations(g, readLayers(root)), unreferenced: unreferenced(g) };
}

// ---- plan and apply ---------------------------------------------------------------------------------------------------

export interface Step { id: string; title: string; why: string; files: string[]; risk: string; /** Edits the repository; run with ONECREW_ARCHITECT_STEP set to the title. */ run?: string; verify: string }
export interface Plan { version: 1; steps: Step[]; hash: string }

const PLAN = join('.onecrew', 'architect-plan.json');

const hashOf = (steps: Step[]): string => createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 16);

export function makePlan(f: Findings, verify: string, run?: string): Plan {
  const steps: Step[] = [
    ...f.cycles.map((c, i): Step => ({ id: `cycle-${i + 1}`, title: `Break the import cycle through ${c.files.join(', ')}`, why: c.edges.map((e) => `${e.from}:${e.line} imports ${e.to}`).join('; '), files: c.files, risk: 'moving a shared type or function can change import order at run time', ...(run ? { run } : {}), verify })),
    ...f.violations.map((v, i): Step => ({ id: `layer-${i + 1}`, title: `Remove ${v.rule} at ${v.from}:${v.line}`, why: `${v.from}:${v.line} imports ${v.to}`, files: [v.from, v.to], risk: 'the dependency may have to be inverted behind an interface', ...(run ? { run } : {}), verify })),
  ];
  return { version: 1, steps, hash: hashOf(steps) };
}

export function writePlan(root: string, plan: Plan): void {
  const path = join(root, PLAN);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(plan, null, 2)}\n`);
}

export function readPlan(root: string): Plan {
  const path = join(root, PLAN);
  if (!existsSync(path)) throw new Error('no plan yet: run onecrew architect plan');
  const plan = JSON.parse(readFileSync(path, 'utf8')) as Plan;
  if (plan.hash !== hashOf(plan.steps)) throw new Error('the plan file was edited after it was made; run onecrew architect plan again and approve the new hash');
  return plan;
}

export type Shell = (command: string, cwd: string, env: Record<string, string>) => number;
const shell: Shell = (command, cwd, env) => spawnSync(command, { cwd, shell: true, stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1;

/** Runs the approved plan. Without the plan's own hash as approval, nothing runs. */
export function apply(root: string, approve: string | undefined, run: Shell = shell, out: (t: string) => void = console.log): number {
  const plan = readPlan(root);
  if (!plan.steps.length) { out('the plan has no steps: nothing to apply.'); return 0; }
  if (!approve) { out(`not approved. Read the plan (onecrew architect plan --show), then approve exactly it: onecrew architect apply --approve ${plan.hash}`); return 2; }
  if (approve !== plan.hash) { out(`the approval ${approve} is not this plan's hash (${plan.hash}); nothing ran`); return 2; }
  for (const [i, s] of plan.steps.entries()) {
    out(`step ${i + 1}/${plan.steps.length}: ${s.title}`);
    if (s.run) {
      const code = run(s.run, root, { ONECREW_ARCHITECT_STEP: s.title, ONECREW_ARCHITECT_FILES: s.files.join(',') });
      if (code !== 0) { out(`step ${s.id} failed (exit ${code}); stopped`); return 1; }
    } else out('  no delegate command in this plan: hand this step to an agent (onecrew dispatch), then the check below runs');
    const verified = run(s.verify, root, {});
    if (verified !== 0) { out(`verification failed after ${s.id}: ${s.verify} (exit ${verified}); stopped`); return 1; }
    out(`  verified: ${s.verify}`);
  }
  return 0;
}

export const ARCHITECT_HELP = `onecrew architect inspect [--json]     import cycles, layer violations and unreferenced files, with files and lines
onecrew architect plan [--verify "<command>"] [--run "<command>"] [--show]
                                       a plan with a hash; --run is the command that edits (for example an agent dispatch)
onecrew architect apply --approve <hash>
                                       runs the plan only if the hash matches, verifying after every step

Layers are optional: .onecrew/architecture.json lists each layer's folders and the layers it may import.`;

export function architectCommand(args: string[], root: string, out: (t: string) => void = console.log, run?: Shell): number {
  const [sub] = args;
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  if (sub === 'inspect') {
    const f = inspect(resolve(root));
    if (args.includes('--json')) { out(JSON.stringify(f, null, 2)); return 0; }
    out(`${f.files} files, ${f.edges} imports`);
    for (const c of f.cycles) out(`cycle: ${c.files.join(' <-> ')}\n${c.edges.map((e) => `  ${e.from}:${e.line} -> ${e.to}`).join('\n')}`);
    for (const v of f.violations) out(`layer: ${v.from}:${v.line} -> ${v.to} (${v.rule})`);
    if (f.unreferenced.length) out(`unreferenced (heuristic; entry points and tests are skipped):\n${f.unreferenced.map((x) => `  ${x}`).join('\n')}`);
    if (!f.cycles.length && !f.violations.length) out('no cycles or layer violations.');
    return 0;
  }
  if (sub === 'plan') {
    if (args.includes('--show')) { const p = readPlan(root); out(JSON.stringify(p, null, 2)); return 0; }
    const f = inspect(resolve(root));
    const plan = makePlan(f, flag('--verify') ?? 'npm test', flag('--run'));
    writePlan(root, plan);
    out(`${plan.steps.length} step(s) written to ${PLAN}. Hash: ${plan.hash}`);
    out(plan.steps.length ? `approve with: onecrew architect apply --approve ${plan.hash}` : 'nothing to plan.');
    return 0;
  }
  if (sub === 'apply') return apply(root, flag('--approve'), run, out);
  out(ARCHITECT_HELP);
  return sub ? 2 : 0;
}
