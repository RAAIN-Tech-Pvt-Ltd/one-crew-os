/**
 * The pages and screens a part of an application has, read from its own files (issue 394): file-based routers, routers
 * written in code, a sitemap, and the navigation of an Android or iOS app. It reads declarations and runs nothing, so a
 * route built at run time is not found.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

export interface Route { path: string; /** The file that declares it. */ file: string; target: 'web' | 'android' | 'ios' }

const slug = (part: string): string => part.replace(/^\[\[?\.\.\.(.+?)\]?\]$/, '*$1').replace(/^\[\[?(.+?)\]?\]$/, ':$1');
const join2 = (...parts: string[]): string => `/${parts.join('/').split('/').filter(Boolean).join('/')}`;

/** Next.js, Nuxt and SvelteKit: the file's place is its address. */
function fileRoute(file: string): string | undefined {
  let m = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:[jt]sx?|mdx?)$/.exec(file);
  if (m) {
    const parts = (m[1] ?? '').split('/').filter(Boolean);
    // A slot or an intercepted route has no address of its own.
    if (parts.some((p) => p.startsWith('@') || /^\(\.{1,3}\)/.test(p))) return undefined;
    return join2(...parts.filter((p) => !/^\(.*\)$/.test(p)).map(slug));
  }
  m = /(?:^|\/)routes\/(?:(.*)\/)?\+page\.svelte$/.exec(file);
  if (m) return join2(...(m[1] ?? '').split('/').filter((p) => p && !/^\(.*\)$/.test(p)).map(slug));
  m = /(?:^|\/)pages\/(.*)\.(?:[jt]sx?|vue|mdx?)$/.exec(file);
  if (m && !/^(api\/|_)|\.(test|spec)$/.test(m[1]!)) return join2(...m[1]!.replace(/(^|\/)index$/, '').split('/').filter(Boolean).map(slug));
  return undefined;
}

const ROUTER = /createBrowserRouter|createHashRouter|createMemoryRouter|createRoutesFromElements|useRoutes|RouteObject|createRouter|VueRouter|RouterModule|provideRouter|<Route\b|@react-router\/dev\/routes/;
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|<Route\b|<\/Route>|\bpath\s*[:=]\s*\{?\s*(["'`])((?:(?!\1)[^\\\n])*)\1|\broute\(\s*(["'])((?:(?!\3)[^\\\n])*)\3|\bindex\(|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/>|=>|[{}()>]/g;

/** Routes written in code, nested ones with the address of the ones around them. */
export function codeRoutes(text: string): string[] {
  if (!ROUTER.test(text)) return [];
  const out: string[] = [], config = text.includes('@react-router/dev/routes');
  const stack: { path?: string; kind: 'brace' | 'tag' | 'call' | 'paren' }[] = [];
  let tag = 0;
  const base = (): string => join2(...stack.reduce<string[]>((a, f) => (f.path === undefined ? a : f.path.startsWith('/') ? [f.path] : [...a, f.path]), []));
  const popTo = (kind: string): void => { const i = stack.findLastIndex((f) => f.kind === kind); if (i >= 0) stack.length = i; };
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0];
    if (t.startsWith('//') || t.startsWith('/*')) continue;
    if (t === '<Route') { stack.push({ kind: 'tag' }); tag = stack.length; }
    else if (t === '</Route>') popTo('tag');
    // `/>` ends the open tag itself; `>` leaves it open for its children.
    else if (t === '/>') { if (tag && stack.length === tag) { stack.pop(); tag = 0; } }
    else if (t === '>') { if (tag && stack.length === tag) tag = 0; }
    else if (t === '{') stack.push({ kind: 'brace' });
    else if (t === '}') popTo('brace');
    else if (m[4] !== undefined) { stack.push({ kind: 'call', path: m[4] }); out.push(base()); }
    else if (t === '(') stack.push({ kind: 'paren' });
    else if (t === ')') { const i = stack.findLastIndex((f) => f.kind === 'paren' || f.kind === 'call'); if (i >= 0) stack.length = i; }
    else if (t === 'index(') { if (config) out.push(base()); stack.push({ kind: 'paren' }); }
    else if (m[2] !== undefined && stack.length) { stack.at(-1)!.path = m[2]; out.push(base()); }
  }
  return out;
}

const all = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => m[1]!);

/** What the module's files declare, each address once. */
export function routesIn(root: string, module: string): Route[] {
  const dir = resolve(root, module);
  if (relative(root, dir).startsWith('..') || !existsSync(dir)) throw new Error(`there is no '${module}' in this workspace`);
  const r = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', '.'], { cwd: statSync(dir).isDirectory() ? dir : resolve(dir, '..'), encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('the pages are read from the files git knows, and this folder is not in a git repository');
  const base = statSync(dir).isDirectory() ? dir : resolve(dir, '..');
  const files = r.stdout.split('\0').filter((f) => f && !/(^|\/)(node_modules|dist|build|coverage)\/|\.(test|spec)\.[a-z]+$/.test(f)).filter((f) => base === dir || f === basename(dir));
  const found = new Map<string, Route>();
  const add = (path: string, file: string, target: Route['target']): void => { const key = `${target} ${path}`; if (!found.has(key)) found.set(key, { path, file, target }); };
  for (const f of files) {
    const full = join(base, f), shown = relative(root, full).replace(/\\/g, '/');
    // A module can begin inside the router's own folder, so the whole path decides.
    const own = fileRoute(shown);
    if (own) { add(own, shown, 'web'); continue; }
    const code = /\.([jt]sx?|vue|mjs)$/.test(f), nav = /\.(kt|xml|storyboard)$/.test(f);
    if (!code && !nav) continue;
    if (statSync(full).size > 1_000_000) continue;
    const text = readFileSync(full, 'utf8');
    if (code) for (const p of codeRoutes(text)) add(p, shown, 'web');
    else if (/sitemap[^/]*\.xml$/.test(f)) for (const u of all(text, /<loc>\s*([^<\s]+)\s*<\/loc>/g)) { if (URL.canParse(u)) add(new URL(u).pathname, shown, 'web'); }
    else if (f.endsWith('.xml') && /<navigation\b/.test(text)) for (const n of all(text, /<(?:fragment|activity|dialog)\b[^>]*?android:id="@\+?id\/([\w.]+)"/g)) add(n, shown, 'android');
    else if (f.endsWith('.kt')) for (const n of all(text, /\bcomposable\(\s*(?:route\s*=\s*)?"([^"]+)"/g)) add(n, shown, 'android');
    else if (f.endsWith('.storyboard')) for (const n of all(text, /storyboardIdentifier="([^"]+)"/g)) add(n, shown, 'ios');
  }
  return [...found.values()].sort((a, b) => a.target.localeCompare(b.target) || a.path.localeCompare(b.path));
}
