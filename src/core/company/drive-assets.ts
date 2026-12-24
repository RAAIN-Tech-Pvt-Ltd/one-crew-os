/**
 * The company Drive's part of the asset inventory (issue 176): the documents in the mapped folders, read as one person,
 * and records copied into the Drive when the storage plan keeps them there.
 *
 * The reports are files anyone in the workspace may read, so the restricted and personal folders (contracts, payroll,
 * people's records, legal papers) are never read into them, whoever asks. Copying makes new files only: nothing that is
 * in the Drive is changed, and a file of the same name is left alone.
 */
import { mayOpen, type Person } from '../drive/access.ts';
import { DOC, FOLDER, type DriveApi, type DriveFile } from '../drive/api.ts';
import type { DriveConfig, Expanded } from '../drive/layout.ts';
import { assess, fileNameOf, link, migrationLinks, recordText, type Asset, type Inventory, type PublishResult } from './assets.ts';

const FILES_CAP = 500;
const TEXT_CAP = 200_000;
const DEPTH_CAP = 8;
/** A document whose words can be read and compared; anything else is listed by name only. */
const readable = (f: DriveFile): boolean => f.mimeType === DOC || f.mimeType.startsWith('text/');

/** The folder of the company Drive each storage category is kept in. */
export const FOLDERS: Record<string, string> = { policies: 'company/policies', knowledge: 'company/knowledge', decisions: 'company/knowledge', projects: 'projects' };

export interface DriveSide { api: DriveApi; config: DriveConfig; layout: Expanded[] }

/** Adds what the person may open in the company Drive to an inventory. A folder that fails is listed as inaccessible. */
export async function addDrive(inv: Inventory, { api, config, layout }: DriveSide, p: Person): Promise<Inventory> {
  const out: Inventory = { ...inv, assets: [...inv.assets], inspected: [...inv.inspected], inaccessible: [...inv.inaccessible] };
  const mapped = new Map(Object.entries(config.folders).map(([key, id]) => [id, key]));
  const seen = new Set<string>();
  const kept = layout.filter((e) => config.folders[e.key] && ['restricted', 'personal'].includes(e.sensitivity)).length;
  for (const e of layout) {
    const folder = config.folders[e.key];
    if (!folder || ['restricted', 'personal'].includes(e.sensitivity)) continue;
    const source = `Google Drive ${e.key}`;
    try {
      const door = await mayOpen(api, layout, config, p, folder);
      if (!door.ok) { out.inaccessible.push({ source, why: door.why }); continue; }
      let left = FILES_CAP;
      const walk = async (id: string, path: string, depth: number): Promise<void> => {
        for (const f of await api.children(id)) {
          if (seen.has(f.id) || mapped.has(f.id)) continue;
          seen.add(f.id);
          if (f.mimeType === FOLDER) { if (depth < DEPTH_CAP) await walk(f.id, `${path}/${f.name}`, depth + 1); continue; }
          if (left === 0) return;
          if (!(await mayOpen(api, layout, config, p, f.id)).ok) continue;
          left--;
          out.assets.push({
            platform: 'drive', id: `drive:${f.id}`, name: `${path}/${f.name}`, location: f.webViewLink ?? `https://drive.google.com/open?id=${f.id}`, version: f.modifiedTime,
            ...(f.owners?.[0]?.emailAddress ? { owner: f.owners[0].emailAddress } : {}), modified: f.modifiedTime,
            access: (await api.permissions(f.id)).some((x) => x.type === 'anyone') ? 'public' : 'private',
            ...(e.key.startsWith('departments/') ? { department: e.key.split('/')[1]! } : {}),
            text: readable(f) ? (await api.content(f.id)).slice(0, TEXT_CAP) : '',
          });
        }
      };
      await walk(folder, e.name, 0);
      out.inspected.push(source);
      if (left === 0) out.inaccessible.push({ source, why: `only its first ${FILES_CAP} files were read` });
    } catch (err) { out.inaccessible.push({ source, why: (err as Error).message.slice(0, 200) }); }
  }
  if (kept) out.inaccessible.push({ source: 'Google Drive restricted folders', why: `${kept} hold people, pay, contract or legal records, which are never read into a report` });
  return out;
}

/** Copies each record the plan keeps in Drive into its folder, as a new Google Doc that names its source. */
export async function publishToDrive(root: string, inv: Inventory, { api, config, layout }: DriveSide, p: Person, o: { now?: Date; decide?: (title: string, source: string) => string } = {}): Promise<PublishResult> {
  const now = o.now ?? new Date();
  const r: PublishResult = { written: [], skipped: [], failed: [] };
  for (const e of assess(root, inv, now).entries) {
    if (!e.publishable || e.provider !== 'drive') continue;
    const a = inv.assets.find((x) => x.id === e.asset.id) as Asset;
    const had = migrationLinks(root).records[a.id];
    if (had) { r.skipped.push({ id: a.id, why: `already migrated to ${had.to}` }); continue; }
    const key = FOLDERS[e.category!]!; const folder = config.folders[key];
    try {
      if (!folder) throw new Error(`the ${key} folder is not set up yet: onecrew company drive setup`);
      const allowed = await mayOpen(api, layout, config, p, folder, true);
      if (!allowed.ok) throw new Error(`refused: ${p.id} may not write to ${key}: ${allowed.why}`);
      const name = fileNameOf(a).replace(/\.(md|mdx|markdown)$/i, '');
      if ((await api.children(folder)).some((f) => f.name === name)) { r.skipped.push({ id: a.id, why: `${key} already has ${name}; nothing was overwritten` }); continue; }
      const made = await api.create(folder, name, DOC, { text: recordText(a, e, now.toISOString()), type: 'text/markdown' });
      link(root, a, `drive:${made.id}`, now, e.kind.startsWith('decision') ? o.decide : undefined);
      r.written.push(`${key}/${name}`);
    } catch (err) { r.failed.push({ id: a.id, why: (err as Error).message.slice(0, 200) }); }
  }
  return r;
}
