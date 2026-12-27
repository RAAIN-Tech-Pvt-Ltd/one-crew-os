/**
 * The company Drive's part of offboarding: every file and folder in the company's folder that was shared
 * with the person by name stops being shared with them, once the offboarding is approved. The files stay where they are
 * and everyone else's access is untouched. What OneCrew cannot end is said: files the person owns, groups, and what the
 * Drive shares with the whole company.
 */
import type { DriveApi, DriveFile } from '../drive/api.ts';
import type { DriveConfig } from '../drive/layout.ts';
import { noAddress } from './people.ts';

export interface DriveRevocation { removed: string[]; stillShared: string[]; responses: string[]; notChecked: string[] }


/** Whether the file sits under one of the company's own folders. */
async function inside(api: DriveApi, config: DriveConfig, file: DriveFile): Promise<boolean> {
  const own = new Set([...Object.values(config.folders), ...(config.root ? [config.root] : [])]);
  for (let at: DriveFile | undefined = file, hops = 0; at && hops < 20; hops++) {
    if (own.has(at.id)) return true;
    const up: string | undefined = at.parents[0];
    if (!up) return false;
    if (own.has(up)) return true;
    at = await api.file(up);
  }
  return false;
}

export async function revokeDrive(api: DriveApi, config: DriveConfig, who: { id: string; email: string; drive?: { email: string } }): Promise<DriveRevocation> {
  const r: DriveRevocation = { removed: [], stillShared: [], responses: [], notChecked: [] };
  // Everything shared with either of their addresses ends, also with one no owner approved.
  const addresses = [...new Set([who.email, ...(who.drive ? [who.drive.email] : [])].map((x) => x.toLowerCase()))].filter((x) => !noAddress(x)), theirs = (x: string | undefined): boolean => x !== undefined && addresses.includes(x.toLowerCase());
  const groups = Object.entries(config.groups ?? {}).filter(([, ids]) => ids.includes(who.id)).map(([g]) => g);
  if (groups.length) r.notChecked.push(`Google groups: take them out of ${groups.join(', ')} in Google Workspace and in .onecrew/drive.json`);
  r.notChecked.push('Google account: what the Drive shares with everyone at the company ends when you suspend their Google Workspace account');
  const shared: DriveFile[] = [];
  let outside = 0;
  for (const f of new Map((await Promise.all(addresses.map((x) => api.sharedWith(x)))).flat().map((f) => [f.id, f])).values()) { if (await inside(api, config, f)) shared.push(f); else outside++; }
  if (outside) r.notChecked.push(`Google Drive: ${outside} file(s) outside the company's folder are shared with them and were left alone`);
  // Folders first, from the top: ending a folder's share ends what its files took from it.
  const ids = new Set(shared.map((f) => f.id));
  const depth = (f: DriveFile): number => (ids.has(f.parents[0] ?? '') ? 1 + depth(shared.find((x) => x.id === f.parents[0])!) : 0);
  for (const f of [...shared].sort((a, b) => depth(a) - depth(b))) {
    for (const p of (await api.permissions(f.id)).filter((x) => x.type === 'user' && theirs(x.emailAddress))) {
      if (p.role === 'owner') { r.responses.push(`drive:${f.name}: they own it; pass it to someone else in Google Workspace`); continue; }
      try { await api.unshare(f.id, p.id!); r.responses.push(`drive:${f.name}: no longer shared with them`); }
      catch (e) { r.responses.push(`drive:${f.name}: failed ${(e as Error).message.slice(0, 200)}`); }
    }
  }
  // The answer is what the Drive says now, not what was asked of it.
  for (const f of shared) ((await api.permissions(f.id)).some((x) => x.type === 'user' && theirs(x.emailAddress)) ? r.stillShared : r.removed).push(`drive:${f.name}`);
  return r;
}
