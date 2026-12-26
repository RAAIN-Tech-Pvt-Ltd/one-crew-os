/**
 * The company Drive on a company server. On a computer the key file is named by ONECREW_DRIVE_KEY; a server has no
 * window to put a file in, so an owner pastes the key once and it is kept in the server's own closed data folder,
 * never in the company repository. It is kept only after Google accepted it and the folders were made.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { employees } from '../company/people.ts';
import type { DriveApi } from '../drive/api.ts';
import { setUp } from '../drive/company-drive.ts';
import { GoogleDrive, type OAuthKey, type ServiceKey } from '../drive/google.ts';
import { expand, readConfig, writeConfig } from '../drive/layout.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

const file = (home: string): string => join(home, 'host', 'drive-key.json');

/** Makes the kept key the one every Drive command and page on this server uses. */
export function useDriveKey(home: string, env: NodeJS.ProcessEnv = process.env): void {
  if (existsSync(file(home))) env.ONECREW_DRIVE_KEY = file(home);
  else if (env.ONECREW_DRIVE_KEY === file(home)) delete env.ONECREW_DRIVE_KEY;
}

const driveAccount = (home: string): string | undefined => { const k = readKept(home); return k.account ?? k.client_email; };
export const readKept = (home: string): Partial<ServiceKey & OAuthKey> => readRecord(file(home), {});
export function keepDriveKey(home: string, key: ServiceKey | OAuthKey): void { writeJsonAtomic(file(home), key, 0o600); useDriveKey(home); }

export function driveState(root: string, home: string): { account?: string; folders: number; of: number } {
  const c = readConfig(root), layout = expand(employees(root), c.departments);
  const account = existsSync(file(home)) ? driveAccount(home) : undefined;
  return { ...(account ? { account } : {}), folders: layout.filter((e) => c.folders[e.key]).length, of: layout.length };
}

/** The folder's id, from its address in Drive or typed as it is. */
export function folderId(v: string): string {
  const id = /\/folders\/([\w-]+)/.exec(v)?.[1] ?? v.trim();
  if (!/^[\w-]{10,100}$/.test(id)) throw new Error('paste the address of the Drive folder, such as https://drive.google.com/drive/folders/...');
  return id;
}

export async function connectDriveKey(root: string, home: string, text: string, folder: string, make: (k: ServiceKey) => DriveApi = (k) => new GoogleDrive(k)): Promise<string> {
  let key: Partial<ServiceKey> | null;
  try { key = JSON.parse(text) as Partial<ServiceKey> | null; } catch { throw new Error('that is not a service account key: paste the whole JSON file'); }
  if (typeof key?.client_email !== 'string' || typeof key.private_key !== 'string') throw new Error('that is not a service account key: client_email and private_key are missing');
  const top = folderId(folder), c = readConfig(root), layout = expand(employees(root), c.departments);
  // Only what is needed, and never an address of the key's own choosing to send the signed request to.
  const kept: ServiceKey = { client_email: key.client_email, private_key: key.private_key };
  const api = make(kept);
  if (!(await api.file(top))) throw new Error(`that folder is not shared with ${kept.client_email}: share it in Google Drive as an editor, then try again`);
  const r = await setUp(api, layout, { ...c, backend: 'google' }, top);
  writeConfig(root, r.config);
  keepDriveKey(home, kept);
  return `The company Drive is connected: ${r.made.length} folder${r.made.length === 1 ? '' : 's'} made and ${r.kept.length} already there. Who may open them in Google Drive was not changed: everyone the top folder is shared with can open them all, People (HR), Finance and Legal too.`;
}

export function forgetDriveKey(home: string): string {
  rmSync(file(home), { force: true });
  useDriveKey(home);
  return 'The server no longer has the key. The folders in Drive are left as they are.';
}
