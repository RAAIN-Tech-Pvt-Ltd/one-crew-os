/**
 * The one check command. Editors' hooks, git hooks and CI all run `onecrew standards check`, so there is no second
 * implementation to disagree with the first. Each check returns pass, fail or skip; a skipped check is reported as
 * skipped with its reason and never counted as passed.
 */
import { isTaskListName, taskLines } from '../work/tasks.ts';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { dataHome } from '../paths.ts';
import { isAlive, killTree } from '../runs/tree.ts';
import { sharedDir } from '../shared-host.ts';
import { stepSlots, takeSlot } from '../step-slots.ts';
import { sparesTemplate } from './env-files.ts';
import { git } from './git.ts';
import { withLayers } from './layers.ts';
import { checksAllowed, NOT_ALLOWED } from '../trust.ts';
import { findSecrets, SECRET_PATTERNS } from './secrets.ts';
import { OPTIONS_FILE } from './options.ts';
import { defaultJobs, Passes, together } from '../testing/passes.ts';
import { discoverProjects, websitePages } from '../workspace.ts';
import { recordsOwed } from '../docs.ts';
import type { Step, StandardsOptions } from './options.ts';

export { git } from './git.ts';
export { findSecrets, SECRET_PATTERNS } from './secrets.ts';

export type Tier = 'fast' | 'full' | 'pr' | 'message';

export interface CheckResult {
  id: string;
  status: 'pass' | 'fail' | 'skip';
  details: string[];
  ms: number;
  /** When this step passed on the same files; it did not run now. */
  reused?: number;
}

export interface RunOptions {
  tier: Tier;
  /** Files come from the staged index instead of the working tree. */
  staged?: boolean;
  /** A commit message (or the whole command line that carries it), for the signature and Docs-Impact checks. */
  message?: string;
  /** Run only these check ids. */
  only?: string[];
  /** Overrides git: the files to check. */
  files?: string[];
  /** The fast steps in place of the tier's own: the tests a change reaches run beside them (`tests --changed`). */
  affected?: boolean;
  /** Run every step, also one that already passed on the same files. */
  noCache?: boolean;
  /** True once a newer run has replaced this one; a running step is then ended and the next is not started. */
  superseded?: () => boolean;
}

export interface RunReport {
  tier: Tier;
  results: CheckResult[];
  ok: boolean;
  files: number;
}

// ---- helpers ------------------------------------------------------------------------------------------------------

/**
 * The folder whose settings govern `from`. Inside a repository that is the outermost settings file up to the
 * repository's top, so a project folder and the root answer the same; its own file adds to them (layers.ts).
 */
export function findStandardsRoot(from: string): string | null {
  let dir = resolve(from);
  let nearest: string | null = null;
  let outermost: string | null = null;
  for (;;) {
    if (existsSync(join(dir, OPTIONS_FILE))) {
      nearest ??= dir;
      outermost = dir;
    }
    if (outermost && existsSync(join(dir, '.git'))) return outermost;
    const parent = dirname(dir);
    if (parent === dir) return nearest;
    dir = parent;
  }
}

const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const posix = (p: string) => p.replace(/\\/g, '/');

export function changedFiles(root: string, mode: 'working' | 'staged' | 'pr', base: string): string[] {
  if (mode === 'staged') return lines(git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR'])).map(posix);
  if (mode === 'pr') {
    for (const b of [`origin/${base}`, base]) {
      const out = git(root, ['diff', '--name-only', '--diff-filter=ACMR', `${b}...HEAD`]);
      if (out.trim()) return lines(out).map(posix);
    }
    return [];
  }
  const tracked = lines(git(root, ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']));
  const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
  return [...new Set([...tracked, ...untracked])].map(posix);
}

/** Every path a change touches, with the old name of a moved file and the ones it deleted: what was removed can break a test too. */
export function touchedPaths(root: string, base: string): string[] {
  const list = (...args: string[]): string[] => lines(git(root, args)).map(posix);
  const from = [`origin/${base}`, base].find((b) => git(root, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`]).trim());
  return [...new Set([
    ...list('diff', '--name-only', '--no-renames', 'HEAD'),
    ...list('ls-files', '--others', '--exclude-standard'),
    ...(from ? list('diff', '--name-only', '--no-renames', `${from}...HEAD`) : []),
  ])];
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Whether a protected-path rule covers this file. */
export const isProtectedBy = (glob: string, file: string): boolean => globToRegExp(glob).test(file) && !sparesTemplate(glob, file);

export const matchesAny = (file: string, globs: string[]): boolean => globs.some((g) => globToRegExp(g).test(file));

function readText(root: string, file: string, max = 1_000_000): string | null {
  try {
    const p = join(root, file);
    if (statSync(p).size > max) return null;
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function allMarkdown(root: string, dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(join(root, dir)); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules' || n === '.git') continue;
      const rel = posix(join(dir, n));
      let st;
      try { st = statSync(join(root, rel)); } catch { continue; }
      if (st.isDirectory()) walk(rel);
      else if (n.endsWith('.md')) out.push(rel);
    }
  };
  for (const d of dirs) walk(d);
  return out;
}

const DOC_DIRS = ['.docs', '.changes', '.claude/rules', '.claude/skills'];

// ---- the checks ---------------------------------------------------------------------------------------------------

type Check = {
  id: string;
  /** Tiers this check runs in. */
  tiers: Tier[];
  run: (ctx: Ctx) => { status: 'pass' | 'fail' | 'skip'; details: string[] };
  when?: (o: StandardsOptions) => boolean;
};

interface Ctx {
  root: string;
  o: StandardsOptions;
  files: string[];
  whole: boolean;
  message: string | undefined;
}

const ok = (details: string[] = []) => ({ status: 'pass' as const, details });
const bad = (details: string[]) => ({ status: 'fail' as const, details });
const skip = (why: string) => ({ status: 'skip' as const, details: [why] });

function docFiles(ctx: Ctx): string[] {
  if (ctx.whole) return allMarkdown(ctx.root, [...DOC_DIRS]).concat(existsSync(join(ctx.root, 'README.md')) ? ['README.md'] : []);
  return ctx.files.filter((f) => f.endsWith('.md'));
}

const CHECKS: Check[] = [
  {
    id: 'rules.hygiene', tiers: ['fast', 'full', 'pr'],
    run: ({ root, o, files, whole }) => {
      const dir = '.claude/rules';
      if (!existsSync(join(root, dir))) return skip('no .claude/rules folder');
      if (!whole && !files.some((f) => f.startsWith(dir + '/'))) return skip('no rule changed');
      const rules = readdirSync(join(root, dir)).filter((f) => f.endsWith('.md'));
      const problems: string[] = [];
      let always = 0;
      const own = [...o.steps.fast, ...o.steps.full, ...o.steps.pr].map((s) => s.id).concat(o.ruleEnforcers ?? []);
      const known = new Set(CHECKS.map((c) => c.id).concat(['steps', 'UNENFORCED'], own));
      const families = own.filter((id) => id.endsWith('*')).map((id) => id.slice(0, -1));
      const unknown: { file: string; id: string }[] = [];
      for (const f of rules) {
        const text = readText(root, `${dir}/${f}`) ?? '';
        const scoped = /^---\s*\r?\n[\s\S]*?\bpaths:/.test(text);
        if (!scoped) always += Buffer.byteLength(text);
        for (const m of text.matchAll(/Enforced by:?\s*([^\n]+)/g)) {
          for (const id of (m[1] ?? '').match(/`([^`]+)`/g) ?? []) {
            const bare = id.replace(/`/g, '').split(/[ (]/)[0] ?? '';
            if (bare && !known.has(bare) && !families.some((p) => bare.startsWith(p)) && !bare.includes('/') && !bare.includes('.py') && !bare.includes('.ts') && /^[a-z]+\.[a-z-]+$/.test(bare)) unknown.push({ file: `${dir}/${f}`, id: bare });
          }
        }
      }
      let listed = new Set<string>();
      // Your command is asked only when something is left to explain, and a command that fails explains nothing.
      if (unknown.length && o.ruleEnforcersCommand) {
        if (!checksAllowed(root, o)) return skip(`${unknown.length} rule${unknown.length === 1 ? ' names a check' : 's name checks'} only this repository's own command knows; ${NOT_ALLOWED}`);
        try {
          listed = new Set(execFileSync(o.ruleEnforcersCommand, { windowsHide: true, cwd: root, shell: true, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).split(/\s+/).filter(Boolean));
        } catch (err) {
          problems.push(`ruleEnforcersCommand failed (${o.ruleEnforcersCommand}): ${(err as Error).message.split('\n')[0]}`);
        }
      }
      const missing = unknown.filter((u) => !listed.has(u.id));
      for (const u of missing) problems.push(`${u.file}: names enforcer '${u.id}', which does not exist`);
      if (missing.length) problems.push('if these are checks of your own, declare them: standards set ruleEnforcers "id,prefix.*"   or: standards set ruleEnforcersCommand "<command that prints the ids>"');
      if (always > o.rulesBudgetBytes) problems.push(`always-loaded rules total ${always} bytes, over the budget of ${o.rulesBudgetBytes} (rulesBudgetBytes)`);
      return problems.length ? bad(problems) : ok([`${rules.length} rules, ${always} bytes always loaded`]);
    },
  },
  {
    // Rules written twice drift apart: another agent's file names the rule files and never repeats them (ADR 0004).
    id: 'agents.pointers', tiers: ['fast', 'full', 'pr'],
    run: ({ root, files, whole }) => {
      const dir = '.claude/rules';
      const pointers = ['AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md'].filter((f) => existsSync(join(root, f)));
      if (!pointers.length || !existsSync(join(root, dir))) return skip('no pointer file beside .claude/rules');
      if (!whole && !files.some((f) => pointers.includes(f) || f.startsWith(`${dir}/`))) return skip('no pointer or rule changed');
      const sentence = (line: string) => line.trim().replace(/^(?:[-*]|\d+\.)\s+/, '');
      const owner = new Map<string, string>();
      // onecrew.md is itself the short pointer that the marked block repeats.
      for (const f of readdirSync(join(root, dir)).filter((n) => n.endsWith('.md') && n !== 'onecrew.md')) {
        for (const line of (readText(root, `${dir}/${f}`) ?? '').split('\n')) {
          const text = sentence(line);
          if (text.length >= 60 && !/^[#|<]/.test(text)) owner.set(text, `${dir}/${f}`);
        }
      }
      const problems: string[] = [];
      for (const f of pointers) {
        const text = readText(root, f) ?? '';
        const copied = new Set(text.split('\n').flatMap((l) => owner.get(sentence(l)) ?? []));
        for (const rule of copied) problems.push(`${f}: repeats a line of ${rule}; name the file instead`);
        for (const m of text.matchAll(/(?:`|^@)(\.claude\/[\w./-]+\.md)/gm)) if (!existsSync(join(root, m[1]!))) problems.push(`${f}: points at ${m[1]}, which does not exist`);
      }
      return problems.length ? bad(problems) : ok();
    },
  },
  {
    id: 'docs.links', tiers: ['fast', 'full', 'pr'],
    run: (ctx) => {
      const docs = docFiles(ctx).filter((f) => !matchesAny(f, ctx.o.linkCheckSkip));
      if (!docs.length) return skip('no markdown changed');
      const problems: string[] = [];
      for (const f of docs) {
        const text = readText(ctx.root, f);
        if (text === null) continue;
        for (const link of text.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
          const target = link[1] ?? '';
          if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
          if (!existsSync(resolve(ctx.root, dirname(f), decodeURIComponent(target)))) problems.push(`${f}: link '${target}' does not exist`);
        }
      }
      return problems.length ? bad(problems) : ok([`${docs.length} document(s)`]);
    },
  },
  {
    id: 'docs.headings', tiers: ['fast', 'full', 'pr'],
    run: (ctx) => {
      const docs = docFiles(ctx);
      if (!docs.length) return skip('no markdown changed');
      const problems: string[] = [];
      const pictograph = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2705}\u{274C}]/u;
      for (const f of docs) {
        let inFence = false;
        for (const l of (readText(ctx.root, f) ?? '').split(/\r?\n/)) {
          if (/^```/.test(l)) inFence = !inFence;
          if (!inFence && /^#{1,6}\s/.test(l) && pictograph.test(l)) problems.push(`${f}: heading '${l.trim()}' has an emoji or symbol`);
        }
      }
      return problems.length ? bad(problems) : ok();
    },
  },
  {
    id: 'docs.adr', tiers: ['fast', 'full', 'pr'],
    run: ({ root, files, whole }) => {
      const dir = '.docs/adr';
      if (!existsSync(join(root, dir))) return skip('no .docs/adr folder');
      if (!whole && !files.some((f) => f.startsWith(dir + '/'))) return skip('no ADR changed');
      const index = readText(root, `${dir}/README.md`) ?? '';
      const problems: string[] = [];
      for (const f of readdirSync(join(root, dir)).filter((n) => /^\d{4}-.+\.md$/.test(n) && !n.startsWith('0000-'))) {
        if (!index.includes(f)) problems.push(`${dir}/${f}: not listed in ${dir}/README.md`);
        if (!/\*\*Status:\*\*/.test(readText(root, `${dir}/${f}`) ?? '')) problems.push(`${dir}/${f}: no **Status:** line`);
      }
      return problems.length ? bad(problems) : ok();
    },
  },
  {
    // A capability record is the source of truth for what a feature does, so it cannot drift silently: the table must
    // be parseable and the review date recent, and the fix is one command, not a hunt.
    id: 'docs.features', tiers: ['fast', 'full', 'pr'],
    run: ({ root }) => {
      const dir = join(root, '.docs', 'features');
      if (!existsSync(dir)) return skip('no .docs/features folder');
      const names = readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('_') && f !== 'README.md');
      if (!names.length) return skip('no capability records');
      const problems: string[] = [];
      let reviewed = 0;
      const STALE_DAYS = 90;
      for (const f of names) {
        const text = readFileSync(join(dir, f), 'utf8');
        const row = /^\|\s*([^|]+)\|\s*([^|]+)\|\s*(\d{4}-\d{2}-\d{2})\s*\|/m.exec(text);
        if (!row) { problems.push(`.docs/features/${f}: no owner table (| Owner | Status | Last reviewed |) to stamp; onecrew docs feature update cannot fix it`); continue; }
        reviewed++;
        const days = Math.floor((Date.now() - Date.parse(row[3]!.trim())) / 86_400_000);
        if (days < 0) problems.push(`.docs/features/${f}: Last reviewed ${row[3]!.trim()} is in the future`);
        else if (days > STALE_DAYS) problems.push(`.docs/features/${f}: last reviewed ${days} days ago; read it and run: onecrew docs feature update ${f.replace(/\.md$/, '')}`);
      }
      return problems.length ? bad(problems) : ok([`${reviewed} record(s), each with a current review date`]);
    },
  },
  {
    // Diagrams are text: a block that is empty or names no diagram kind renders as nothing on the site, and the
    // person finds out only there. Checked here as text, which is what an author and a renderer both read.
    id: 'docs.mermaid', tiers: ['fast', 'full', 'pr'],
    run: (ctx) => {
      const docs = docFiles(ctx).concat(existsSync(websitePages(ctx.root)) ? readdirSync(websitePages(ctx.root)).filter((f) => f.endsWith('.md')).map((f) => relative(ctx.root, join(websitePages(ctx.root), f)).replaceAll('\\', '/')) : []);
      const kinds = /^(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|mindmap|timeline|quadrantChart|gitGraph)\b/;
      const problems: string[] = [];
      let blocks = 0;
      for (const f of docs) {
        const lines = (readText(ctx.root, f) ?? '').split(/\r?\n/);
        let block: string[] | null = null;
        let start = 0;
        lines.forEach((l, i) => {
          if (/^```mermaid\s*$/.test(l)) { if (block) problems.push(`${f}:${i + 1}: a mermaid block opens inside another`); block = []; start = i + 1; return; }
          if (block && /^```\s*$/.test(l)) {
            blocks++;
            const first = block.find((x) => x.trim());
            if (!first) problems.push(`${f}:${start + 1}: an empty mermaid block`);
            else if (!kinds.test(first.trim())) problems.push(`${f}:${start + 1}: the block names no diagram kind (graph, flowchart, sequenceDiagram, ...)`);
            block = null;
            return;
          }
          if (block) block.push(l);
        });
        if (block) problems.push(`${f}: a mermaid block is not closed`);
      }
      return problems.length ? bad(problems) : ok([`${blocks} mermaid block(s) checked`]);
    },
  },
  {
    id: 'work.one-list', tiers: ['fast', 'full', 'pr'], when: (o) => Boolean(o.work.oneList),
    run: ({ root, o, files }) => {
      if (!files.length) return skip('no changed files');
      // Only what changed: a list the person chose to leave where it was fails when someone writes in it again.
      const hits = files.filter((f) => isTaskListName(f) && !f.startsWith(`${o.workDir}/`) && taskLines(readText(root, f) ?? '').length)
        .map((f) => `${f} is a second task list. Move its "- [ ]" lines into ${o.workDir}/tasks.md`);
      return hits.length ? bad(hits) : ok();
    },
  },
  {
    id: 'protect.paths', tiers: ['fast', 'full', 'pr'],
    run: ({ o, files }) => {
      if (!files.length) return skip('no changed files');
      // A lockfile the package manager rewrote arrives together with its package.json; on its own it was edited by hand.
      const rewritten = (f: string) => /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f) && files.includes(f.replace(/[^/]+$/, 'package.json'));
      // One message a file: the repository and its project may both protect it.
      const hits = files.flatMap((f) => o.protectedPaths.filter((p) => isProtectedBy(p.glob, f) && !(rewritten(f) && /lockfile/.test(p.why))).slice(0, 1).map((p) => `${f} is ${p.why}. ${p.instead}`));
      return hits.length ? bad(hits) : ok();
    },
  },
  {
    id: 'secrets.scan', tiers: ['fast', 'full', 'pr'],
    run: ({ root, files }) => {
      if (!files.length) return skip('no changed files');
      const problems: string[] = [];
      let scanned = 0;
      for (const f of files) {
        const text = readText(root, f, 2_000_000);
        if (text === null || text.includes('\u0000')) continue;
        scanned++;
        for (const name of findSecrets(text)) problems.push(`${f}: looks like a ${name}`);
      }
      return problems.length ? bad(problems) : ok([`${scanned} file(s) scanned for ${SECRET_PATTERNS.length} high-confidence patterns`]);
    },
  },
  {
    id: 'agents.signature', tiers: ['fast', 'pr', 'message'], when: (o) => o.forbidAgentSignatures,
    run: ({ o, message }) => {
      if (!message) return skip('no commit message to check');
      const found = signatureIn(message, o);
      return found ? bad([`the message carries an agent signature: ${found}`]) : ok();
    },
  },
  {
    id: 'docs.co-change', tiers: ['fast', 'pr', 'message'], when: (o) => o.docsImpact,
    run: ({ o, files, message }) => {
      if (!o.docsImpactRules.length) return skip('no docsImpactRules configured (.onecrew/standards.json)');
      const owed = o.docsImpactRules.filter((r) => files.some((f) => matchesAny(f, r.code)) && !files.some((f) => matchesAny(f, r.docs)));
      if (!owed.length) return ok();
      if (message && /Docs-Impact:\s*(updated|none,\s*\S+)/i.test(message)) return ok(['Docs-Impact stated in the message']);
      return bad(owed.map((r) => `changed code (${r.code.join(', ')}) but none of ${r.docs.join(', ')}; update the doc, or add a "Docs-Impact: none, <reason>" line to the commit message`));
    },
  },
  {
    // A capability record names the files that prove it, so a change to one of them is a change to the capability: the
    // record moves in the same commit (a new status line, or at least a fresh review date), or the message says why not.
    id: 'docs.records', tiers: ['message'],
    run: ({ root, files, message }) => {
      if (!existsSync(join(root, '.docs', 'features'))) return skip('no .docs/features folder');
      if (!files.length) return skip('no staged files');
      const owed = recordsOwed(root, files);
      if (!owed.length) return ok();
      if (message && /Docs-Impact:\s*none,\s*\S+/i.test(message)) return ok(['Docs-Impact: none stated in the message']);
      return bad(owed.map((r) => `${r.paths.join(', ')} ${r.paths.length > 1 ? 'are' : 'is'} named by .docs/features/${r.record}.md, which this commit leaves as it was; bring its status and What works up to date, or run: onecrew docs feature update ${r.record}. If the capability did not change, add "Docs-Impact: none, <reason>"`));
    },
  },
  {
    id: 'boundary.terms', tiers: ['fast', 'full', 'pr'], when: (o) => o.packs.includes('boundary'),
    run: (ctx) => {
      const docs = docFiles(ctx).filter((f) => !f.startsWith('.claude/'));
      if (!docs.length) return skip('no markdown changed');
      const re = new RegExp(`\\b(${ctx.o.boundaryTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
      const problems: string[] = [];
      for (const f of docs) {
        for (const [i, l] of (readText(ctx.root, f) ?? '').split(/\r?\n/).entries()) {
          if (/^#{1,6}\s/.test(l) && re.test(l)) problems.push(`${f}:${i + 1}: business term in a heading ('${l.trim().slice(0, 60)}'); move it to the business repository`);
        }
      }
      return problems.length ? bad(problems.slice(0, 20)) : ok();
    },
  },
];

export function signatureIn(text: string, o: StandardsOptions): string {
  if (text.includes('\u{1F916}')) return 'robot emoji';
  const flat = text.replace(/["']/g, '\n');
  for (const p of o.forbiddenCommitLines) {
    try {
      const m = new RegExp(p, 'im').exec(flat);
      if (m) return m[0].trim();
    } catch { /* an invalid pattern in the config is skipped, not fatal */ }
  }
  return '';
}

// ---- steps (your own commands) ------------------------------------------------------------------------------------

/**
 * Steps are the heavy part of a check (a type check, a whole test suite). Several terminals, agents or repositories
 * asking at once would run them all at the same time and starve the machine, so one runs at a time per person and
 * the others wait their turn; on a shared server they also share a fixed number of slots (`step-slots.ts`). A step
 * started inside a step (a test that runs checks) is already inside the lock.
 */
const LOCK_ENV = 'ONECREW_STEP_LOCK_HELD';

async function withStepLock<T>(stop: () => boolean, work: () => Promise<T>): Promise<T | null> {
  if (process.env[LOCK_ENV]) return work();
  const lock = join(dataHome(), 'step.lock');
  mkdirSync(dirname(lock), { recursive: true });
  for (;;) {
    if (stop()) return null;
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), String(process.pid));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let holder = 0;
      try { holder = Number(readFileSync(join(lock, 'pid'), 'utf8')); } catch { /* being created, or just released */ }
      // A holder that died leaves its lock behind; one that has not written its pid yet is given a few seconds.
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if ((holder && !isAlive(holder)) || (!holder && age > 5000)) rmSync(lock, { recursive: true, force: true });
      else await new Promise((r) => setTimeout(r, 1000));
    }
  }
  // On a shared server, steps are also limited across everyone: this one takes one of the server's slots.
  let slot: (() => void) | null = null;
  try {
    const shared = sharedDir();
    if (shared) {
      slot = await takeSlot(shared, stepSlots(), { stop });
      if (!slot) return null;
    }
    return await work();
  } finally {
    slot?.();
    rmSync(lock, { recursive: true, force: true });
  }
}

type StepResult = { status: 'pass' | 'fail'; details: string[]; ms: number };

function startStep(root: string, step: Step, stop: () => boolean): Promise<StepResult> {
  return new Promise((done) => {
      const start = Date.now();
      const child = spawn(step.command, { cwd: step.dir ? join(root, step.dir) : root, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, [LOCK_ENV]: '1' } });
      let out = '';
      const keep = (d: Buffer) => { out = (out + d.toString()).slice(-4000); };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const end = () => { if (child.pid) killTree(child.pid); else child.kill(); };
      const timer = setTimeout(end, 15 * 60 * 1000);
      // A newer run of the same checks has replaced this one: its answer is no longer wanted, so stop spending the machine on it.
      const watch = setInterval(() => { if (stop()) end(); }, 2000);
      const finish = () => { clearTimeout(timer); clearInterval(watch); };
      child.on('error', (err) => { finish(); done({ status: 'fail', details: [`could not run: ${err.message}`], ms: Date.now() - start }); });
      child.on('exit', (code) => {
        finish();
        const tail = out.trim().split(/\r?\n/).slice(-12);
        done({ status: code === 0 ? 'pass' : 'fail', details: code === 0 ? [`exit 0: ${step.command}`] : [`exit ${code}: ${step.command}`, ...tail], ms: Date.now() - start });
      });
  });
}

const REPLACED: StepResult = { status: 'fail', details: ['replaced by a newer run before it started'], ms: 0 };

/** Each step in its order, those of different projects together. The person's turn is taken once for all of them where they overlap, and for one step at a time where they do not. */
async function runSteps(root: string, steps: Step[], jobs: number, stop: () => boolean): Promise<StepResult[]> {
  const alone = jobs < 2 || new Set(steps.map((s) => s.dir ?? '')).size < 2;
  const each = (s: Step): Promise<StepResult> => (stop() ? Promise.resolve(REPLACED) : startStep(root, s, stop));
  if (alone) return together(steps, () => '', 1, async (s) => (await withStepLock(stop, () => each(s))) ?? REPLACED);
  return (await withStepLock(stop, () => together(steps, (s) => s.dir ?? '', jobs, each))) ?? steps.map(() => REPLACED);
}

// ---- runner -------------------------------------------------------------------------------------------------------

export async function runChecks(root: string, own: StandardsOptions, opts: RunOptions): Promise<RunReport> {
  const o = withLayers(root, own);
  const whole = opts.tier === 'full' || opts.tier === 'pr';
  const files = opts.files ?? (opts.tier === 'message' ? changedFiles(root, 'staged', o.baseBranch) : opts.staged ? changedFiles(root, 'staged', o.baseBranch) : opts.tier === 'pr' ? changedFiles(root, 'pr', o.baseBranch) : changedFiles(root, 'working', o.baseBranch));
  const ctx: Ctx = { root, o, files, whole: whole && !opts.files, message: opts.message };
  const results: CheckResult[] = [];
  for (const c of CHECKS) {
    if (opts.only && !opts.only.includes(c.id)) continue;
    if (!c.tiers.includes(opts.tier)) continue;
    if (c.when && !c.when(o)) continue;
    const t = Date.now();
    let r;
    try { r = c.run(ctx); } catch (err) { r = bad([`the check itself failed: ${(err as Error).message}`]); }
    results.push({ id: c.id, status: r.status, details: r.details, ms: Date.now() - t });
  }
  if (opts.tier !== 'message') {
    const steps = o.steps[opts.tier === 'fast' || opts.affected ? 'fast' : opts.tier === 'full' ? 'full' : 'pr'];
    const run = !steps.length || checksAllowed(root, o);
    const owed: Step[] = [];
    const skipped = new Map<Step, CheckResult>();
    for (const s of steps) {
      if (opts.only && !opts.only.includes(`step:${s.id}`)) continue;
      if (s.when?.length && !files.some((f) => matchesAny(f, s.when as string[])) && !whole) {
        skipped.set(s, { id: `step:${s.id}`, status: 'skip', details: ['no changed file matches its "when" globs'], ms: 0 });
        continue;
      }
      if (!run) { skipped.set(s, { id: `step:${s.id}`, status: 'skip', details: [NOT_ALLOWED], ms: 0 }); continue; }
      owed.push(s);
    }
    const dirs = [...new Set([...steps.map((s) => s.dir ?? ''), ...(owed.length ? discoverProjects(root).map((p) => posix(relative(root, p.dir))) : [])])];
    const passes = (): Passes | null => (opts.noCache || !owed.length ? null : new Passes(root, { dirs, skip: [o.workDir] }));
    const before = passes();
    const keys = new Map(owed.map((s) => [s, before?.key(s.command, s.dir) ?? null]));
    const known = new Map(owed.map((s) => [s, before?.passedAt(keys.get(s)!) ?? null]));
    const todo = owed.filter((s) => !known.get(s));
    const ran = await runSteps(root, todo, o.tests?.jobs ?? defaultJobs(), opts.superseded ?? (() => false));
    const after = todo.length ? passes() : null;
    for (const s of steps) {
      if (!keys.has(s)) { const r = skipped.get(s); if (r) results.push(r); continue; }
      const at = known.get(s);
      if (at) { results.push({ id: `step:${s.id}`, status: 'pass', details: [`reused: passed at ${new Date(at).toISOString().slice(0, 16)}Z on the same files (--no-cache runs it): ${s.command}`], ms: 0, reused: at }); continue; }
      const r = ran[todo.indexOf(s)]!;
      if (r !== REPLACED && !opts.superseded?.()) before?.record(r.status === 'fail' ? keys.get(s)! : after!.keyAfter(before, s.command, s.dir), r.status === 'pass');
      results.push({ id: `step:${s.id}`, status: r.status, details: r.details, ms: r.ms });
    }
  }
  return { tier: opts.tier, results, ok: results.every((r) => r.status !== 'fail'), files: files.length };
}

export function formatReport(r: RunReport): string {
  const mark = { pass: 'pass', fail: 'FAIL', skip: 'skip' } as const;
  const out = r.results.map((x) => {
    const head = `${(x.reused ? 'reused' : mark[x.status]).padEnd(6)} ${x.id.padEnd(18)} ${x.status === 'pass' ? (x.details[0] ?? '') : ''}`.trimEnd();
    const body = x.status === 'pass' ? [] : x.details.map((d) => `        ${d}`);
    return [head, ...body].join('\n');
  });
  const count = (s: string) => r.results.filter((x) => x.status === s).length;
  const reused = r.results.filter((x) => x.reused).length;
  out.push(`\n${count('pass') - reused} passed,${reused ? ` ${reused} reused from an earlier pass (they did not run now),` : ''} ${count('fail')} failed, ${count('skip')} skipped (skipped checks did not run, and are not passes); ${r.files} changed file(s); tier ${r.tier}`);
  return out.join('\n');
}

export { relative };
