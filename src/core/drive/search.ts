/**
 * What a question may be answered from in the company's Google Drive. The whole connected Drive is searched, by name and
 * content, and each file found is checked for the person who asks before its text is read: in a folder of the layout both
 * the folder's rule and the Drive's sharing must allow it, anywhere else the Drive must share it with them (access.ts).
 * Folders and sharing are read for every question and never kept.
 */
import { query, withhold } from '../knowledge/index.ts';
import { mayOpenFile, type Look, type Person } from './access.ts';
import { DOC, SHEET, SLIDES, type DriveApi, type DriveFile } from './api.ts';
import type { DriveConfig, Expanded } from './layout.ts';

export interface DriveSource {
  api: DriveApi; config: DriveConfig; layout: Expanded[];
  /** The Google account the Drive is connected as, and the employee who signed in with it. */
  account?: string; by?: string;
}
export interface DriveFound { evidence: { ref: string; text: string }[]; notes: string[] }

const LOOKED = 100, READ = 6, LISTED = 40, AT_ONCE = 8, WORDS = 8;
const PASSAGE = 2_400, BIGGEST = 5_000_000;
/** A Drive that does not answer must not hold the question up. */
const PATIENCE_MS = 25_000;

const text = (m: string): boolean => m === DOC || m === SHEET || m === SLIDES || /^text\/|^application\/(json|xml|x-yaml|yaml|csv)$/.test(m);
const where = (f: DriveFile): string => (f.webViewLink ? ` ${f.webViewLink}` : '');
export const wordsIn = (question: string): string[] => query(question).split(' OR ').map((w) => w.replaceAll('"', '')).filter(Boolean).slice(0, WORDS);

/** The part of a long text that holds most of the words. */
function best(whole: string, words: string[]): string {
  const body = withhold(whole).text;
  let at = 0, most = -1;
  for (let i = 0; i < body.length; i += PASSAGE / 2) {
    const part = body.slice(i, i + PASSAGE).toLowerCase(), n = words.filter((w) => part.includes(w.toLowerCase())).length;
    if (n > most) { most = n; at = i; }
  }
  return body.slice(at, at + PASSAGE);
}

async function look(s: DriveSource, person: Person, question: string): Promise<DriveFound> {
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
  const passages = await Promise.all(found.slice(0, READ).map(async (f) => {
    const ref = `Google Drive: ${f.name}${where(f)}`;
    if (!text(f.mimeType) || Number(f.size ?? 0) > BIGGEST) return { ref, text: 'It matches the question. Only its name is known here: the text of this kind of file is not read.' };
    try { return { ref, text: best(await s.api.content(f.id), words) }; } catch { return { ref, text: 'It matches the question, but its text could not be read.' }; }
  }));
  const line = (f: DriveFile): string => withhold(`${f.name} (changed ${f.modifiedTime.slice(0, 10)})`).text;
  return { evidence: [...passages, { ref: 'Google Drive files', text: [
    'Google Drive is connected. Files this person may open:',
    ...(found.length ? ['Matching the question:', ...found.map(line)] : ['None matches the question.']),
    ...(latest.length ? ['Others, latest first:', ...latest.map(line)] : []),
  ].join('\n') }], notes: [] };
}

export async function searchDrive(s: DriveSource, person: Person, question: string, patience = PATIENCE_MS): Promise<DriveFound> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('it did not answer in time')), patience); });
  try { return await Promise.race([look(s, person, question), late]); }
  catch (e) {
    const why = (e as Error).message;
    return { evidence: [{ ref: 'Google Drive', text: 'Google Drive is connected but could not be read for this question.' }], notes: [`Google Drive: ${why}`] };
  } finally { clearTimeout(timer); }
}
