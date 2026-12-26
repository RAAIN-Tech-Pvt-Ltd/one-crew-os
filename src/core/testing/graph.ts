/**
 * What each source file of a repository uses: imports of JavaScript, TypeScript, Python and Dart, and files named by
 * path (an Angular template, a program a test starts). Read from the text, never by running anything. An edge too many
 * costs a test run; a missing one can hide a failure, so a name that fits several files points at all of them.
 */
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const SOURCE = /\.([cm]?[jt]sx?|py|dart)$/;
const JS_IMPORT = /(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm;
const DART_IMPORT = /^\s*(?:import|export|part)\s+['"]([^'"]+)['"]/gm;
const PY_FROM = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)/gm;
const PY_IMPORT = /^[ \t]*import[ \t]+([\w., \t]+)/gm;
/** One quoted string, or several in a row as `join('..', 'bin', 'x.js')` writes a path. */
const QUOTED = /(['"`])([\w@.\-/ ]{1,200})\1(?:\s*,\s*(['"`])([\w@.\-/ ]{1,200})\3)*/g;

export interface Graph {
  files: ReadonlySet<string>;
  /** Who uses a file. */
  users: ReadonlyMap<string, ReadonlySet<string>>;
  text: (file: string) => string;
}

/** A tsconfig may hold comments and trailing commas. */
function json(text: string): Record<string, unknown> {
  try { return JSON.parse(text) as Record<string, unknown>; } catch { /* try again without them */ }
  const plain = text.replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith('"') ? m : '')).replace(/,(\s*[}\]])/g, '$1');
  try { return JSON.parse(plain) as Record<string, unknown>; } catch { return {}; }
}

const inside = (dir: string, file: string): boolean => dir === '.' || file.startsWith(`${dir}/`);

export function buildGraph(root: string, list: readonly string[]): Graph {
  const files = new Set(list);
  const texts = new Map<string, string>();
  const text = (f: string): string => {
    let t = texts.get(f);
    if (t === undefined) { try { t = readFileSync(join(root, f), 'utf8'); } catch { t = ''; } texts.set(f, t); }
    return t;
  };
  const users = new Map<string, Set<string>>();
  const uses = (from: string, to: string | undefined): void => { if (to && to !== from && files.has(to)) (users.get(to) ?? users.set(to, new Set()).get(to)!).add(from); };

  const script = (base: string): string | undefined => {
    const stem = base.replace(/\.(js|mjs|cjs|jsx)$/, '');
    return [base, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.mts', '.cts', '.d.ts'].map((x) => stem + x), ...['ts', 'tsx', 'js', 'mjs'].map((x) => `${base}/index.${x}`)].find((c) => files.has(c));
  };

  // `paths` of each tsconfig, for the files under its folder.
  const aliases = list.filter((f) => /(^|\/)[jt]sconfig[^/]*\.json$/.test(f)).flatMap((f) => {
    const c = json(text(f)).compilerOptions as { baseUrl?: string; paths?: Record<string, string[]> } | undefined;
    if (!c?.paths) return [];
    const dir = posix.dirname(f);
    return Object.entries(c.paths).map(([from, to]) => ({ dir, head: from.replace(/\*$/, ''), open: from.endsWith('*'), to: (Array.isArray(to) ? to : []).map((t) => posix.normalize(posix.join(dir, c.baseUrl ?? '.', t))) }));
  });
  const aliased = (file: string, spec: string): string[] => aliases
    .filter((a) => inside(a.dir, file) && (a.open ? spec.startsWith(a.head) : spec === a.head))
    .flatMap((a) => a.to.map((t) => script(a.open ? t.replace('*', spec.slice(a.head.length)) : t) ?? ''));

  // A Python module answers to each dotted name that starts in a folder which is not itself a package.
  const modules = new Map<string, string[]>();
  for (const f of list) {
    if (!f.endsWith('.py')) continue;
    const parts = f.replace(/(\/__init__)?\.py$/, '').split('/');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0 && files.has(`${parts.slice(0, i).join('/')}/__init__.py`)) continue;
      const name = parts.slice(i).join('.');
      modules.set(name, [...(modules.get(name) ?? []), f]);
    }
  }
  const python = (file: string, name: string): boolean => {
    const hits = modules.get(name);
    if (!hits) return false;
    // Two projects may each have a `utils`: the one that shares the importing file's top folder is meant, if there is one.
    const top = file.split('/')[0]!;
    const near = hits.filter((h) => h.split('/')[0] === top);
    for (const h of near.length ? near : hits) uses(file, h);
    return true;
  };
  const pythonChain = (file: string, name: string): void => { const parts = name.split('.'); for (let i = parts.length; i > 0; i--) python(file, parts.slice(0, i).join('.')); };

  const packages = new Map<string, string>();
  for (const f of list) if (/(^|\/)pubspec\.yaml$/.test(f)) { const n = /^name:\s*['"]?([\w]+)/m.exec(text(f)); if (n) packages.set(n[1]!, posix.dirname(f)); }

  for (const f of list) {
    if (!SOURCE.test(f)) continue;
    const body = text(f);
    const here = posix.dirname(f);
    if (SCRIPT.test(f)) {
      for (const m of body.matchAll(JS_IMPORT)) {
        const spec = (m[1] ?? m[2] ?? m[3] ?? m[4])!;
        if (spec.startsWith('.')) uses(f, script(posix.normalize(posix.join(here, spec))));
        else for (const hit of aliased(f, spec)) uses(f, hit);
      }
    } else if (f.endsWith('.dart')) {
      for (const m of body.matchAll(DART_IMPORT)) {
        const pkg = /^package:([^/]+)\/(.+)$/.exec(m[1]!);
        if (pkg) { const dir = packages.get(pkg[1]!); if (dir !== undefined) uses(f, posix.normalize(posix.join(dir, 'lib', pkg[2]!))); }
        else if (!m[1]!.includes(':')) uses(f, posix.normalize(posix.join(here, m[1]!)));
      }
    } else {
      for (const m of body.matchAll(PY_FROM)) {
        const names = m[2]!.replace(/#[^\n]*/g, '').replace(/[()\\]/g, ' ').split(',').map((n) => n.trim().split(/\s+/)[0]!).filter(Boolean);
        const dots = /^\.*/.exec(m[1]!)![0].length;
        if (dots) {
          const base = posix.normalize(posix.join(here, ...Array<string>(dots - 1).fill('..'), ...m[1]!.slice(dots).split('.').filter(Boolean)));
          for (const c of [`${base}.py`, `${base}/__init__.py`, ...names.flatMap((n) => [`${base}/${n}.py`, `${base}/${n}/__init__.py`])]) uses(f, c);
        } else {
          pythonChain(f, m[1]!);
          for (const n of names) python(f, `${m[1]}.${n}`);
        }
      }
      for (const m of body.matchAll(PY_IMPORT)) for (const n of m[1]!.split(',')) { const name = n.trim().split(/\s+/)[0]; if (name) pythonChain(f, name); }
    }
    for (const m of body.matchAll(QUOTED)) {
      const path = [...m[0].matchAll(/(['"`])([^'"`]*)\1/g)].map((q) => q[2]!).join('/');
      if (!path.includes('.')) continue;
      for (const at of [posix.normalize(posix.join(here, path)), posix.normalize(path)]) uses(f, at);
    }
  }
  // Pytest gives a conftest.py to every test under its folder without an import.
  for (const c of list) if (/(^|\/)conftest\.py$/.test(c)) for (const f of list) if (/(^|\/)test_[^/]*\.py$|_test\.py$/.test(f) && inside(posix.dirname(c), f)) uses(f, c);
  return { files, users, text };
}

/** A file that only hands on what others hold: passing through it is not a step. */
const BARREL = /(^|\/)(__init__\.py|index\.[cm]?[jt]sx?)$/;

/**
 * Everything that uses `file`, directly or through others. With `steps`, only that many links away; a conftest.py is
 * then not followed, because it would lead to every test under it.
 */
export function reachedFrom(g: Graph, file: string, steps?: number): Set<string> {
  const seen = new Set<string>([file]);
  let edge = [file];
  for (let n = 0; edge.length && (steps === undefined || n < steps); n++) {
    const next: string[] = [];
    // The list grows while it is walked: what a barrel file hands on is as near as the barrel itself.
    for (const cur of edge) {
      if (steps !== undefined && cur !== file && cur.endsWith('conftest.py')) continue;
      for (const user of g.users.get(cur) ?? []) {
        if (seen.has(user)) continue;
        seen.add(user);
        (steps !== undefined && BARREL.test(user) ? edge : next).push(user);
      }
    }
    edge = next;
  }
  seen.delete(file);
  return seen;
}
