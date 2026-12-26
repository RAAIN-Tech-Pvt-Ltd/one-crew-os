/**
 * What a question may be answered from in the company's Google Drive. The whole connected Drive is searched, by name and
 * content, and each file found is checked for the person who asks before its text is read: in a folder of the layout both
 * the folder's rule and the Drive's sharing must allow it, anywhere else the Drive must share it with them (access.ts).
 * Folders and sharing are read for every question and never kept.
 */
import { query, withhold } from '../knowledge/index.ts';
import { mayOpenFile, type Look, type Person } from './access.ts';
import { kindOf, pieces, readDocument, type Part, type Reader } from '../documents/text.ts';
import { EXPORTS, type DriveApi, type DriveFile } from './api.ts';
import type { DriveConfig, Expanded } from './layout.ts';

export interface DriveSource {
  api: DriveApi; config: DriveConfig; layout: Expanded[];
  /** The Google account the Drive is connected as, and the employee who signed in with it. */
  account?: string; by?: string;
}
export interface DriveFound { evidence: { ref: string; text: string }[]; notes: string[]; /** How many files were opened and read. */ read?: number }

const LOOKED = 100, READ = 10, LISTED = 40, AT_ONCE = 8, WORDS = 12;
const PIECE = 2_000, PIECES = 18, EACH = 6, SMALL = 6_000, WHOLE = 40_000, BIGGEST = 25_000_000;
/** A Drive that does not answer must not hold the question up, and neither may one slow file. */
const PATIENCE_MS = 40_000, FILE_MS = 15_000;

const where = (f: DriveFile): string => (f.webViewLink ? ` ${f.webViewLink}` : '');
export const wordsIn = (question: string): string[] => query(question).split(' OR ').map((w) => w.replaceAll('"', '')).filter(Boolean).slice(0, WORDS);

/** Texts read before, by file and the moment it last changed. Who may open a file is still asked every time. */
const read = new Map<string, Part[]>();
let held = 0;
const HOLD = 40_000_000;
const sizeOf = (p: readonly Part[]): number => p.reduce((n, x) => n + x.text.length, 0);
async function partsOf(api: DriveApi, f: DriveFile, run?: Reader): Promise<Part[]> {
  const key = `${api.kind}:${api.kind === 'google' ? f.id : `${f.id}:${(await api.content(f.id)).length}`}:${f.modifiedTime}`, before = read.get(key);
  if (before) { read.delete(key); read.set(key, before); return before; }
  // Google's own kinds come as the Office file they export to.
  const parts = (await readDocument(f.name, EXPORTS[f.mimeType] && api.kind === 'google' ? EXPORTS[f.mimeType]! : EXPORTS[f.mimeType] ? 'text/plain' : f.mimeType, await api.bytes(f), run)).map((p) => ({ ...p, title: withhold(p.title).text, text: withhold(p.text).text }));
  read.set(key, parts); held += sizeOf(parts);
  for (const [k, v] of read) { if (held <= HOLD || k === key) break; read.delete(k); held -= sizeOf(v); }
  return parts;
}

const has = (text: string, w: string): number => { let n = 0; for (let i = text.indexOf(w); i >= 0 && n < 5; i = text.indexOf(w, i + w.length)) n++; return n; };
/** Whether the question names this file, which asks for all of it and not for the lines that match. */
const names = (question: string, file: string): boolean => {
  const plain = (t: string): string => ` ${t.toLowerCase().replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()} `, name = plain(file);
  return name.trim().length > 3 && plain(question.replace(/\.[a-z0-9]{2,5}\b/gi, '')).includes(name);
};

/** The pieces of all the files that hold most of the words. A word few pieces have counts for more, and so does one in the file's name or a heading. */
export function pick(files: readonly { name: string; parts: readonly Part[] }[], question: string): string[] {
  const words = wordsIn(question).map((w) => w.toLowerCase());
  const all = files.flatMap((f, file) => pieces(f.parts, PIECE).map((p, at) => ({ file, at, p, text: p.text.toLowerCase(), head: `${f.name} ${p.title}`.toLowerCase() })));
  const weight = new Map(words.map((w) => [w, Math.log(1 + all.length / (1 + all.filter((x) => x.text.includes(w)).length))]));
  const scored = all.map((x) => ({ ...x, score: words.reduce((n, w) => { const c = has(x.text, w); return n + weight.get(w)! * (c / (c + 1.2) * 2.2 + (x.head.includes(w) ? 0.8 : 0)); }, 0) })).sort((a, b) => b.score - a.score || a.file - b.file || a.at - b.at);
  const whole = files.map((f) => { const n = sizeOf(f.parts); return n <= SMALL || (n <= WHOLE && names(question, f.name)); });
  const keep = new Map<number, typeof scored>();
  let n = 0;
  for (const x of scored) { if (whole[x.file]) continue; const mine = keep.get(x.file) ?? []; if (n >= PIECES || mine.length >= (names(question, files[x.file]!.name) ? PIECES : EACH) || (x.score <= 0 && mine.length)) continue; keep.set(x.file, [...mine, x]); n++; }
  const line = (p: Part): string => (p.title ? `${p.title}\n${p.text.trim()}` : p.text.trim());
  return files.map((f, i) => (whole[i] ? f.parts.map(line).join('\n\n') : `${(keep.get(i) ?? []).sort((a, b) => a.at - b.at).map((x) => line(x.p)).join('\n\n[...]\n\n')}\n\n(Parts of a longer file.)`));
}

async function look(s: DriveSource, person: Person, question: string, run?: Reader): Promise<DriveFound> {
  const p: Person = s.account && s.by === person.id ? { ...person, account: s.account } : person;
  const words = wordsIn(question), seen = new Set<string>(), kept: Look = { outside: true, folders: new Map() };
  const open = async (files: DriveFile[], most: number): Promise<DriveFile[]> => {
    const out: DriveFile[] = [];
    for (let i = 0; i < files.length && out.length < most; i += AT_ONCE) {
      const part = files.slice(i, i + AT_ONCE).filter((f) => !seen.has(f.id));
      for (const f of part) seen.add(f.id);
      const may = await Promise.all(part.map((f) => mayOpenFile(s.api, s.layout, s.config, p, f, kept)));
      out.push(...part.filter((_, j) => may[j]!.ok));
    }
    return out.slice(0, most);
  };
  const found = words.length ? await open(await s.api.find(words, LOOKED), LISTED) : [];
  const latest = found.length < LISTED ? await open(await s.api.find([], LOOKED), LISTED - found.length) : [];
  if (!found.length && !latest.length) return {
    evidence: [{ ref: 'Google Drive', text: 'Google Drive is connected and was searched. It has no file this person may open.' }],
    notes: [`Google Drive has no file you may open. A file counts when Drive shares it with ${p.email}; in the company's folders your role must allow it too.`],
  };
  const notes: string[] = [];
  const opened = await Promise.all(found.slice(0, READ).map(async (f) => {
    const ref = `Google Drive: ${f.name}${where(f)}`;
    if (!EXPORTS[f.mimeType] && !kindOf(f.name, f.mimeType)) return { ref, f, why: 'the text of this kind of file cannot be read' };
    if (Number(f.size ?? 0) > BIGGEST) return { ref, f, why: 'it is larger than 25 MB' };
    let timer: NodeJS.Timeout | undefined;
    try { return { ref, f, parts: await Promise.race([partsOf(s.api, f, run), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('it took too long to read')), FILE_MS); })]) }; } catch (e) { return { ref, f, why: (e as Error).message }; } finally { clearTimeout(timer); }
  }));
  const files = opened.flatMap((o) => (o.parts ? [{ name: o.f.name, parts: o.parts }] : [])), texts = pick(files, question);
  let t = 0;
  const passages = opened.map((o) => (o.parts ? { ref: o.ref, text: texts[t++]! } : { ref: o.ref, text: `It matches the question. Only its name is known here: ${o.why}.` }));
  for (const o of opened) if (o.why && kindOf(o.f.name, o.f.mimeType)) notes.push(`${o.f.name}: ${o.why}`);
  const line = (f: DriveFile): string => withhold(`${f.name} (changed ${f.modifiedTime.slice(0, 10)})`).text;
  return { evidence: [...passages, { ref: 'Google Drive files https://drive.google.com/drive/', text: [
    'Google Drive is connected. Files this person may open:',
    ...(found.length ? ['Matching the question:', ...found.map(line)] : ['None matches the question.']),
    ...(latest.length ? ['Others, latest first:', ...latest.map(line)] : []),
  ].join('\n') }], notes, read: files.length };
}

export async function searchDrive(s: DriveSource, person: Person, question: string, patience = PATIENCE_MS, run?: Reader): Promise<DriveFound> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('it did not answer in time')), patience); });
  try { return await Promise.race([look(s, person, question, run), late]); }
  catch (e) {
    const why = (e as Error).message;
    return { evidence: [{ ref: 'Google Drive', text: 'Google Drive is connected but could not be read for this question.' }], notes: [`Google Drive: ${why}`] };
  } finally { clearTimeout(timer); }
}
