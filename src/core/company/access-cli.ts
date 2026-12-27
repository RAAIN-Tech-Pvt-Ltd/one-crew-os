/**
 * `onecrew company documents` and `company access`: the Documents and Access pages in a terminal. On a computer that is
 * connected to the company's server they ask the server, as the person signed in there; on the server itself, or with no
 * server, they work on the company folder here and prove who is asking with their GitHub sign-in.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path';
import { CompanyView } from '../host/company-view.ts';
import { dataHome } from '../paths.ts';
import { proveActor } from './signin-rule.ts';
import { documentFile, documentsFor, moveDocuments, planMove, type Doc, type MovePlan } from './documents.ts';
import { MORE_ACCESS_HELP, moreAccess, wireHere, type AccessWire, type WireDeps } from './access-more-cli.ts';
import { cleanPath, endAccess, giveAccess, holds, keepApart, readDocAccess, toWords } from './doc-access.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { employees, resolve, type Resolved } from './people.ts';

export const DOCUMENTS_HELP = `onecrew company documents [list [<folder>]] [--as <id>]   the company documents you may open
onecrew company documents pull [<folder>] [--to <folder>] [--as <id>]   download the ones you may open, and no others; a file you changed there is kept
onecrew company documents move <from> <to> [--yes] [--as <id>]   show what moving or renaming a folder changes; with --yes, do it`;
export const ACCESS_HELP = `onecrew company access [show] [--as <id>]   who may open which company documents, and by whose rule
onecrew company access give <folder|all> <everyone|role:<role>|department:<name>|team:<name>|person:<id>> <view|edit|manage> [--until <date>] [--as <id>]   open a folder or file
onecrew company access end <rule> [--as <id>]   end a rule
onecrew company access apart <folder> on|off [--as <id>]   keep a folder closed to the rules of the folders above it
${MORE_ACCESS_HELP}`;

export interface AccessDeps { api?: GitHubApi; view?: Pick<CompanyView, 'address' | 'take'>; onServer?: boolean; more?: WireDeps }
const flag = (a: readonly string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const words = (a: readonly string[]): string[] => a.filter((x, i) => !x.startsWith('--') && !(i > 0 && ['--as', '--to', '--until'].includes(a[i - 1]!)));

interface Rules { rules: { id: string; path: string; words: string; level: string; until?: string; by: string; over: boolean }[]; apart: string[] }
/** The same few things, from the server or from the folder here. */
interface Source {
  wire: AccessWire;
  documents: () => Promise<Doc[]>; file: (path: string) => Promise<Buffer>; plan: (from: string, to: string) => Promise<MovePlan>; move: (p: MovePlan) => Promise<string>; rules: () => Promise<Rules>;
  give: (i: { path: string; to: string; level: string; until?: string }) => Promise<string>; end: (id: string) => Promise<string>; apart: (path: string, on: boolean) => Promise<string>;
}
function fromServer(v: Pick<CompanyView, 'take'>): Source {
  const read = <T>(name: string, q: Record<string, string> = {}): Promise<T> => v.take<T>('GET', `read/${name}?${new URLSearchParams(q)}`);
  const does = async (name: string, b: object): Promise<{ said: string; lines?: string[] }> => (await v.take<{ result: { said: string; lines?: string[] } }>('POST', `do/${name}`, { ...b, confirm: true })).result, act = async (name: string, b: object): Promise<string> => (await does(name, b)).said;
  return {
    wire: { read, act: does },
    documents: async () => (await read<{ documents: Doc[] }>('documents')).documents, file: async (path) => Buffer.from((await read<{ data: string }>('document-file', { path })).data, 'base64'),
    plan: (from, to) => read('document-move', { from, to }), move: (p) => act('document-move', { from: p.from, to: p.to, hash: p.hash }), rules: () => read('access'),
    give: (i) => act('access-give', i), end: (id) => act('access-end', { id }), apart: (path, on) => act('access-apart', { path, on }),
  };
}
function here(root: string, p: Resolved, more?: WireDeps): Source {
  return {
    wire: wireHere(root, p, more),
    documents: async () => documentsFor(root, p), file: async (path) => documentFile(root, p, path).bytes, plan: async (from, to) => planMove(root, p, { from, to }), move: async (m) => moveDocuments(root, p, m),
    rules: async () => { const a = readDocAccess(root), sees = ['company_owner', 'system_administrator', 'auditor'].includes(p.authority); if (!sees) throw new Error('the rules are for a company owner, an administrator or an auditor; company documents list shows what you may open'); return { apart: a.apart, rules: a.rules.map((r) => ({ ...r, words: toWords(r.to), over: !holds(r) })) }; },
    give: async (i) => giveAccess(root, p, i), end: async (id) => endAccess(root, p, id), apart: async (path, on) => keepApart(root, p, path, on),
  };
}

export async function documentsCommand(args: string[], root: string, out: (t: string) => void, deps: AccessDeps = {}): Promise<number> {
  const [what, sub, a, b, c] = [args[0], ...words(args.slice(1))], docs = what === 'documents';
  const help = (): number => { out(docs ? DOCUMENTS_HELP : ACCESS_HELP); return 2; };
  try {
    const view = deps.view ?? new CompanyView(dataHome()), away = view.address() !== undefined && !(deps.onServer ?? process.env.ONECREW_SERVER !== undefined);
    if (!away && !employees(root).length) { out('No company is set up here. Set one up with onecrew company setup, or connect to your company\'s server with onecrew host connect <address>.'); return 0; }
    let s: Source;
    if (away) s = fromServer(view);
    else { const id = proveActor(root, flag(args, 'as') ?? 'me', deps.api ?? ghApi) ?? '', p = resolve(root, id); if (!p) throw new Error(`${id} is not in the people of this company`); s = here(root, p, deps.more); }
    if (docs && (!sub || sub === 'list')) {
      const all = (await s.documents()).filter((d) => !a || d.path === cleanPath(a) || d.path.startsWith(`${cleanPath(a)}/`));
      for (const d of all) out(`${d.level.padEnd(7)} ${d.path}`);
      if (!all.length) out('No documents are open to you here. A company owner opens them: onecrew company access give <folder> <who> <level>');
      return 0;
    }
    if (docs && sub === 'pull') return await pull(s, a, resolvePath(flag(args, 'to') ?? 'company-documents'), out);
    if (docs && sub === 'move' && a && b) {
      const p = await s.plan(a, b);
      for (const f of p.files) out(`${f.from}  to  ${f.to}`);
      out(`${p.files.length} file(s) move; links are put right in ${p.links.length} document(s) and ${p.settings.length} setting(s) follow. Nothing is deleted.`);
      if (p.clash.length) { out(`Already there: ${p.clash.join(', ')}. Choose another name.`); return 1; }
      if (!args.includes('--yes')) { out('Nothing has moved yet. Add --yes to do it.'); return 0; }
      out(`${await s.move(p)}.`);
      return 0;
    }
    if (docs) return help();
    const done = await moreAccess(args.slice(1), s.wire, out);
    if (done !== undefined) return done;
    if (!sub || sub === 'show') {
      const r = await s.rules();
      for (const x of r.rules) out(`${x.id}  ${x.over ? 'ended ' : x.level.padEnd(6)}  ${(x.path || 'all documents').padEnd(32)} ${x.words}${x.until ? ` until ${x.until}` : ''}  (by ${x.by})`);
      for (const x of r.apart) out(`kept apart: ${x}`);
      if (!r.rules.length) out('No rules yet: only the company owner opens documents.');
      return 0;
    }
    if (sub === 'give' && a && b && c) { const until = flag(args, 'until'); out(`${await s.give({ path: a === 'all' ? '' : a, to: b, level: c, ...(until ? { until } : {}) })}.`); return 0; }
    if (sub === 'end' && a) { out(`${await s.end(a)}.`); return 0; }
    if (sub === 'apart' && a && (b === 'on' || b === 'off')) { out(`${await s.apart(a, b === 'on')}.`); return 0; }
    return help();
  } catch (e) { out((e as Error).message); return 1; }
}

/** Files already there with other content are the person's own work, so they are named and left. */
async function pull(s: Source, folder: string | undefined, to: string, out: (t: string) => void): Promise<number> {
  const at = folder ? cleanPath(folder) : '', all = (await s.documents()).filter((d) => !at || d.path === at || d.path.startsWith(`${at}/`));
  let got = 0, same = 0;
  const kept: string[] = [], failed: string[] = [];
  for (const d of all) {
    // The name comes from the server, so it is held to the folder that was chosen here.
    const file = join(to, cleanPath(d.path)), rel = relative(to, file);
    if (rel.startsWith('..') || isAbsolute(rel)) { failed.push(d.path); continue; }
    try {
      const b = await s.file(d.path);
      if (existsSync(file)) { if (readFileSync(file).equals(b)) same++; else kept.push(d.path); continue; }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, b);
      got++;
    } catch (e) { failed.push(`${d.path}: ${(e as Error).message}`); }
  }
  out(`${got} document(s) downloaded to ${to}${same ? `, ${same} already the same` : ''}. These are copies: a change is made in the web app, on the Documents page.`);
  if (kept.length) out(`Different here, and left alone: ${kept.join(', ')}`);
  if (failed.length) out(`Not downloaded: ${failed.join('; ')}`);
  return failed.length ? 1 : 0;
}
