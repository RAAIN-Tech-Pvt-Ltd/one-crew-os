/**
 * Setting the company Drive up and writing records into it. Setup creates the layout's folders that are
 * missing, under the top folder the company shared, and records their ids; it never renames, moves or removes a folder
 * that exists. Exports write OneCrew's records as Sheets in their department's folder: one Sheet per week for the
 * timeclock, made the first time and updated after.
 */
import type { DriveApi, DriveFile } from './api.ts';
import { FOLDER, SHEET } from './api.ts';
import { mayOpen, type Person } from './access.ts';
import { depthOf, parentKey, TOP, type DriveConfig, type Expanded } from './layout.ts';

/** Folders the layout needs that the company's Drive does not have yet, made in order, parents first. */
export async function setUp(api: DriveApi, layout: Expanded[], config: DriveConfig, rootId: string): Promise<{ config: DriveConfig; made: string[]; kept: string[] }> {
  const folders: Record<string, string> = { ...config.folders };
  // The folder the company gave holds the structure and is no part of it.
  for (const [k, id] of Object.entries(folders)) if (id === rootId) delete folders[k];
  // Unless it is the top folder itself, as when OneCrew made it.
  if ((await api.file(rootId))?.name === TOP) folders.onecrew = rootId;
  const made: string[] = [];
  const kept: string[] = [];
  const ordered = [...layout].sort((a, b) => depthOf(layout, a) - depthOf(layout, b));
  for (const e of ordered) {
    const up = parentKey(e), parent = up === undefined ? rootId : folders[up]!;
    if (folders[e.key] && (await api.file(folders[e.key]!))) { kept.push(e.key); continue; }
    // A folder of the same name already under the parent is used as it is, not made again.
    const existing = (await api.children(parent)).find((f) => f.mimeType === FOLDER && f.name === e.name);
    const f: DriveFile = existing ?? await api.create(parent, e.name, FOLDER);
    folders[e.key] = f.id;
    (existing ? kept : made).push(e.key);
  }
  return { config: { ...config, root: config.root ?? rootId, folders }, made, kept };
}

/** Text as one CSV field. */
const field = (v: string | number): string => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const csv = (rows: (string | number)[][]): string => rows.map((r) => r.map(field).join(',')).join('\n') + '\n';

/**
 * Writes a Sheet into a layout folder, as the person asking: made the first time, its content replaced after. The
 * person must be allowed to change that folder, checked against the layout and the Drive's sharing now.
 */
export async function writeSheet(api: DriveApi, layout: Expanded[], config: DriveConfig, p: Person, key: string, name: string, rows: (string | number)[][]): Promise<{ file: DriveFile; made: boolean }> {
  const folder = config.folders[key];
  if (!folder) throw new Error(`the ${key} folder is not set up yet: onecrew company drive setup`);
  const allowed = await mayOpen(api, layout, config, p, folder, true);
  if (!allowed.ok) throw new Error(`refused: ${p.id} may not write to ${key}: ${allowed.why}`);
  const body = { text: csv(rows), type: 'text/csv' };
  const existing = (await api.children(folder)).find((f) => f.name === name);
  if (existing) return { file: await api.update(existing.id, body), made: false };
  return { file: await api.create(folder, name, SHEET, body), made: true };
}
