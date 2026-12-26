/**
 * The company's documents, opened and changed through OneCrew. They are the files of the company repository. GitHub gives
 * a repository as a whole or not at all, so people open single documents here, where each one is checked for them
 * (doc-access.ts), and only OneCrew and the owners need the repository itself.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, posix, relative, isAbsolute } from 'node:path';
import { withhold } from '../knowledge/index.ts';
import { kindOf, readDocument, type Reader } from '../documents/text.ts';
import { cleanPath, levelOn, mayDoc, moveRules, readDocAccess, type Level } from './doc-access.ts';
import type { Resolved } from './people.ts';

export interface Doc { path: string; bytes: number; level: Level }
const BIGGEST = 10_000_000, LONGEST = 400_000;
const TEXT = new Set(['.md', '.mdx', '.txt', '.csv', '.tsv', '.json', '.yml', '.yaml', '.html', '.xml', '']);

const files = (root: string): string[] => {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64e6 });
  if (r.status !== 0) throw new Error('the company repository could not be read');
  // What is hidden (.onecrew, .github, .env) is OneCrew's or the repository's own, never a document.
  return [...new Set(r.stdout.split('\0').filter((p) => p && !p.split('/').some((x) => x.startsWith('.'))))].sort();
};

/** The file itself, never through a link that leads elsewhere. */
function at(root: string, path: string): string {
  const full = join(root, path);
  if (!existsSync(full) || !lstatSync(full).isFile()) throw Object.assign(new Error('that document is not there'), { status: 404 });
  const real = relative(realpathSync(root), realpathSync(full));
  if (real.startsWith('..') || isAbsolute(real) || real.replaceAll('\\', '/').toLowerCase() !== path.toLowerCase()) throw new Error('that document is a link to another place');
  return full;
}
const digest = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** One answer for a document that is closed and one that does not exist, so nobody learns which names are there. */
const none = (): Error => Object.assign(new Error('that document does not exist, or you may not open it'), { status: 404 });

/** Every document the person may open, and at what level. */
export function documentsFor(root: string, p: Resolved, now = Date.now()): Doc[] {
  const a = readDocAccess(root);
  return files(root).flatMap((path) => {
    const level = levelOn(a, p, path, now);
    if (!level) return [];
    try { return [{ path, bytes: lstatSync(join(root, path)).size, level }]; } catch { return []; }
  });
}

export interface Opened { path: string; level: Level; text: string; /** The text is the file itself, so it can be changed here. */ whole: boolean; hash: string; bytes: number }
export async function openDocument(root: string, p: Resolved, asked: string, run?: Reader): Promise<Opened> {
  const path = cleanPath(asked), level = levelOn(readDocAccess(root), p, path);
  if (!level || !files(root).includes(path)) throw none();
  const b = readFileSync(at(root, path)), text = TEXT.has(extname(path).toLowerCase());
  const base = { path, level, hash: digest(b), bytes: b.length };
  if (text) {
    const all = b.toString('utf8');
    const shown = withhold(all).text;
    return { ...base, text: shown.slice(0, LONGEST), whole: shown === all && all.length <= LONGEST };
  }
  if (!kindOf(path, '')) return { ...base, text: '', whole: false };
  const parts = await readDocument(path, '', b, run);
  return { ...base, text: parts.map((x) => `${x.title}\n${x.text}`.trim()).join('\n\n').slice(0, LONGEST), whole: false };
}

/** The file as it is, for a download. */
export function documentFile(root: string, p: Resolved, asked: string): { path: string; bytes: Buffer } {
  const path = cleanPath(asked);
  if (!mayDoc(readDocAccess(root), p, path, 'view') || !files(root).includes(path)) throw none();
  const f = at(root, path);
  if (lstatSync(f).size > BIGGEST) throw new Error('it is larger than 10 MB, so it is opened in the repository');
  return { path, bytes: readFileSync(f) };
}

/** Saves a text document. `hash` is the version the person changed; one changed meanwhile is never overwritten. */
export function saveDocument(root: string, p: Resolved, i: { path: string; text: string; hash?: string }): string {
  const path = cleanPath(i.path), a = readDocAccess(root);
  if (!path || !TEXT.has(extname(path).toLowerCase()) || !extname(path)) throw new Error('only text documents, such as .md, .txt and .csv, are written here');
  if (!mayDoc(a, p, path, 'edit')) throw mayDoc(a, p, path, 'view') ? new Error('you may read this document and not change it') : none();
  if (Buffer.byteLength(i.text) > 2_000_000) throw new Error('the document is larger than 2 MB');
  const full = join(root, path), there = existsSync(full);
  if (there) { if (digest(readFileSync(at(root, path))) !== i.hash) throw new Error('someone changed this document while you had it open. Open it again, then make your change'); }
  else {
    if (i.hash) throw new Error('this document was removed while you had it open');
    // A folder on the way that is a link would write somewhere else.
    for (let d = dirname(path); d !== '.'; d = dirname(d)) if (existsSync(join(root, d)) && !lstatSync(join(root, d)).isDirectory()) throw new Error(`${d} is not a folder`);
    mkdirSync(dirname(full), { recursive: true });
  }
  writeFileSync(full, i.text);
  return `${there ? 'Changed' : 'Added'} ${path}`;
}

export interface MovePlan { from: string; to: string; files: { from: string; to: string }[]; /** Documents whose links are put right. */ links: string[]; /** Settings that name a moved file. */ settings: string[]; clash: string[]; hash: string }
const LINK = /(\]\()([^)\s]+)(\))/g;

/** What moving a folder or file would do. Nothing is changed. */
export function planMove(root: string, p: Resolved, i: { from: string; to: string }): MovePlan {
  const from = cleanPath(i.from), to = cleanPath(i.to), a = readDocAccess(root);
  if (!from || !to || from === to || to.startsWith(`${from}/`)) throw new Error('say what to move and where to, by path');
  for (const x of [from, to]) if (!mayDoc(a, p, x, 'manage')) throw new Error(`you may not move ${x}`);
  const all = files(root), moved = all.filter((f) => f === from || f.startsWith(`${from}/`)).map((f) => ({ from: f, to: `${to}${f.slice(from.length)}` }));
  if (!moved.length) throw new Error(`there is no ${from} in the company's documents`);
  const have = new Set(all.map((f) => f.toLowerCase())), clash = moved.filter((m) => have.has(m.to.toLowerCase())).map((m) => m.to);
  const map = new Map(moved.map((m) => [m.from, m.to]));
  const links = all.filter((f) => f.endsWith('.md') && relink(readFileSync(join(root, f), 'utf8'), f, map) !== undefined);
  const settings = own(root).filter((f) => moved.some((m) => names(readFileSync(join(root, f), 'utf8'), m.from)));
  return { from, to, files: moved, links, settings, clash, hash: digest(Buffer.from(JSON.stringify([moved, links, settings, clash]))) };
}
const own = (root: string): string[] => (spawnSync('git', ['-C', root, 'ls-files', '-z', '.onecrew'], { encoding: 'utf8', windowsHide: true }).stdout ?? '').split('\0').filter((f) => /\.json$/.test(f) && existsSync(join(root, f)));
const names = (text: string, path: string): boolean => text.includes(JSON.stringify(path));

/** The document with its links to moved files put right, and its own links when it moved; undefined when none changes. */
function relink(text: string, file: string, map: ReadonlyMap<string, string>): string | undefined {
  const here = posix.dirname(file), now = posix.dirname(map.get(file) ?? file);
  const next = text.replace(LINK, (all, a: string, target: string, z: string) => {
    if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return all;
    const [path = '', rest = ''] = target.split(/(?=[#?])(.*)/s);
    if (!path) return all;
    let to: string; try { to = posix.normalize(posix.join(here, decodeURI(path))); } catch { return all; }
    const folder = path.endsWith('/'), key = to.replace(/\/$/, '');
    const goes = map.get(key) ?? [...map].flatMap(([f, t]) => (f.startsWith(`${key}/`) ? [t.slice(0, t.length - (f.length - key.length))] : []))[0] ?? key;
    if (goes === key && here === now) return all;
    const rel = posix.relative(now, goes) || '.';
    return `${a}${encodeURI(rel)}${folder ? '/' : ''}${rest}${z}`;
  });
  return next === text ? undefined : next;
}

/** Moves what the person was shown, and nothing when it changed since. Git keeps the way back. */
export function moveDocuments(root: string, p: Resolved, i: { from: string; to: string; hash: string }): string {
  const plan = planMove(root, p, i);
  if (plan.hash !== i.hash) throw new Error('something changed since you looked. Look at the move again');
  if (plan.clash.length) throw new Error(`already there: ${plan.clash.slice(0, 5).join(', ')}. Nothing was moved`);
  const map = new Map(plan.files.map((m) => [m.from, m.to]));
  for (const f of plan.links) writeFileSync(join(root, f), relink(readFileSync(join(root, f), 'utf8'), f, map)!);
  for (const f of plan.settings) { let t = readFileSync(join(root, f), 'utf8'); for (const [a, b] of map) t = t.replaceAll(JSON.stringify(a), JSON.stringify(b)); writeFileSync(join(root, f), t); }
  for (const m of plan.files) { mkdirSync(dirname(join(root, m.to)), { recursive: true }); renameSync(join(root, m.from), join(root, m.to)); }
  moveRules(root, plan.from, plan.to);
  return `Moved ${plan.from} to ${plan.to}: ${plan.files.length} document${plan.files.length === 1 ? '' : 's'}${plan.links.length ? `, with links put right in ${plan.links.length}` : ''}`;
}
