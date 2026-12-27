/**
 * Where a company's own records are kept. They belong to the company, not to a product: a workspace that names a company
 * repository (its business companion) keeps them there, so two products of one company read the same people,
 * departments and rules, and a product's readers never see them. A workspace without one keeps them itself, which is
 * also how the company repository and a company server read theirs.
 *
 * A record still in the product is read and changed there until it is moved, so nothing disappears and no second copy
 * starts. `recordsState` says what is left and `moveToCompany` moves it.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { dataHome, normalizeRoot, workspaceId, workspacePaths } from '../paths.ts';
import { loadConfig } from '../workspace.ts';

const inside = (root: string, dir: string): boolean => { const r = relative(resolve(root), resolve(dir)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
const isFolder = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The company repository this workspace names, or null: none is named, or it is a folder of this same repository. */
export function companyRepository(root: string, home?: string): string | null {
  const os = loadConfig(workspacePaths(root, home).config).companions?.business;
  return os && !inside(root, os) ? resolve(os) : null;
}

/** The folder that holds the company's records for this workspace. */
export function companyHome(root: string, home?: string): string {
  const os = companyRepository(root, home);
  return os && isFolder(os) ? os : root;
}

/** One company file by its path in the repository, such as `.onecrew/drive.json`, where it is now or will be written. */
export function companyFile(root: string, ...path: string[]): string {
  const there = join(companyHome(root), ...path), here = join(root, ...path);
  return there !== here && !existsSync(there) && existsSync(here) ? here : there;
}

/** A record of the company, by its name in `.onecrew/company/`. */
export const companyRecord = (root: string, name: string): string => ((STAFF as readonly string[]).includes(name) && staffApart(root) ? join(staffFolder(root), name) : companyFile(root, '.onecrew', 'company', name));

/**
 * Who works here, what they were approved for and what they may open. Once a company server keeps these itself, they are
 * in its closed data folder and no longer in the repository, where everyone who can open it reads them.
 */
export const STAFF = ['employees.json', 'github-org.json', 'decisions.json', 'hiring.json', 'invites.json', 'onboarding.json', 'authority.json', 'document-access.json', 'drive-access.json', 'access-requests.json', 'sign-in.json'] as const;
const homes = new Map<string, string>();
/** The data folder a server was started with, when it is not this account's own. */
export const useStaffHome = (root: string, home: string): void => { homes.set(normalizeRoot(root), home); };
export const staffFolder = (root: string): string => join(homes.get(normalizeRoot(root)) ?? dataHome(), 'staff', workspaceId(companyHome(root)));
/** Written last when the records are moved, so a move cut short leaves the repository's copy in force. */
export const staffMark = (root: string): string => join(staffFolder(root), 'moved.json');
export const staffApart = (root: string): boolean => existsSync(staffMark(root));

const databaseOf = (folder: string, home: string): string => join(home, 'records', `${workspaceId(folder)}.sqlite`);

/** The database of hours, leave and workflow runs on this computer: one for the company, whichever product is open. */
export function companyDatabase(root: string, home: string = dataHome()): string {
  const there = databaseOf(companyHome(root, home), home), here = databaseOf(root, home);
  return there !== here && !existsSync(there) && existsSync(here) ? here : there;
}

/** What belongs to the company beside `.onecrew/company/`: its storage plan, Drive, Slack and other chat services, and its rules for posts. */
export const COMPANY_FILES = ['storage-plan.json', 'drive.json', 'drive-standin.json', 'connectors.json', 'chat.json', 'social.json'] as const;

function filesUnder(dir: string, base: string): string[] {
  if (!isFolder(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n), s = lstatSync(p);
    return s.isDirectory() ? filesUnder(p, base) : s.isFile() ? [relative(base, p).replaceAll('\\', '/')] : [];
  });
}

/** The company's files in a folder, by path. */
export function companyFilesIn(folder: string): string[] {
  const at = join(folder, '.onecrew');
  return [...filesUnder(join(at, 'company'), folder), ...COMPANY_FILES.filter((n) => existsSync(join(at, n))).map((n) => `.onecrew/${n}`)];
}

export interface RecordsState {
  /** Where the company's records are kept for this workspace. */
  folder: string;
  /** The records are kept apart from this product, in the company's own repository. */
  apart: boolean;
  /** A company repository is named and is not on this computer, so nothing can be kept there. */
  missing?: string;
  /** Company files still in this product, by path. */
  left: string[];
  /** Of those, the ones the company repository already has with other content: a person has to choose. */
  differ: string[];
  /** Hours, leave or workflow runs on this computer are still kept under this product. */
  database: boolean;
}

const same = (a: string, b: string): boolean => readFileSync(a).equals(readFileSync(b));

export function recordsState(root: string, home: string = dataHome()): RecordsState {
  const named = companyRepository(root, home), folder = companyHome(root, home);
  const apart = normalizeRoot(folder) !== normalizeRoot(root);
  if (!apart) return { folder, apart, left: [], differ: [], database: false, ...(named ? { missing: named } : {}) };
  const left = companyFilesIn(root);
  return {
    folder, apart, left,
    differ: left.filter((p) => existsSync(join(folder, p)) && !same(join(root, p), join(folder, p))),
    database: existsSync(databaseOf(root, home)),
  };
}

export interface Moved { files: string[]; database: boolean; folder: string }

/**
 * Moves what is left in the product to the company repository. Every file is written there and read back before any is
 * taken out of the product, and nothing starts while one of them differs. Nothing is committed: both repositories show
 * the change for a person to look at, and git keeps the product's earlier copy.
 */
export function moveToCompany(root: string, home: string = dataHome()): Moved {
  const s = recordsState(root, home);
  if (s.missing) throw new Error(`refused: the company repository ${s.missing} is not on this computer; clone it there, or name another with onecrew init --business <path>`);
  if (!s.apart) throw new Error('refused: this workspace names no company repository, so its records stay here. Name one with: onecrew init --business <path>');
  if (s.differ.length) throw new Error(`refused: ${s.folder} already has ${s.differ.join(', ')} with other content, so nothing was moved. Keep one of the two copies of each, then try again`);
  const from = databaseOf(root, home), to = databaseOf(s.folder, home);
  if (s.database && existsSync(to)) throw new Error(`refused: this computer has hours and leave under the company and under this product, so nothing was moved. Keep one of ${to} and ${from}, then try again`);
  for (const p of s.left) {
    const at = join(s.folder, p);
    if (existsSync(at)) continue;
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, readFileSync(join(root, p)), { flag: 'wx' });
  }
  const bad = s.left.find((p) => !same(join(root, p), join(s.folder, p)));
  if (bad) throw new Error(`${bad} reads back differently in ${s.folder}; nothing was taken out of this product`);
  if (s.database) for (const end of ['-wal', '-shm', '']) if (existsSync(from + end)) renameSync(from + end, to + end);
  for (const p of s.left) rmSync(join(root, p));
  // A folder with anything else in it stays.
  for (const d of [...new Set(s.left.map((p) => dirname(p)))].filter((d) => d.startsWith('.onecrew/company')).sort((a, b) => b.length - a.length)) {
    if (isFolder(join(root, d)) && !readdirSync(join(root, d)).length) rmdirSync(join(root, d));
  }
  return { files: s.left, database: s.database, folder: s.folder };
}

/** Where the records are and what is left to do, in words for a person. */
export function recordsLines(s: RecordsState): string[] {
  if (s.missing) return [`The company repository ${s.missing} is not on this computer, so the company's records are read from and saved to this repository.`, 'Clone it there, or name another: onecrew init --business <path>'];
  if (!s.apart) return [`The company's records are kept in this repository: ${s.folder}`, 'If this is a product, keep them in a repository of the company instead: onecrew init --business <path>'];
  const out = [`The company's records are kept in ${s.folder}`];
  if (!s.left.length && !s.database) return [...out, 'None of them is in this product.'];
  out.push('Still in this product, and read from here until they are moved:', ...s.left.map((p) => `  ${p}${s.differ.includes(p) ? '   the company repository has another version: keep one' : ''}`));
  if (s.database) out.push('  hours, leave and workflow runs on this computer');
  out.push('Move them: onecrew company records move --yes');
  return out;
}

export function movedLine(m: Moved): string {
  const what = [...(m.files.length ? [`${m.files.length} ${m.files.length === 1 ? 'file' : 'files'}`] : []), ...(m.database ? ['the hours, leave and workflow runs'] : [])].join(' and ');
  if (!what) return 'Nothing was left to move.';
  return `Moved ${what} to ${m.folder}.${m.files.length ? ' Look at the change and commit it in both repositories.' : ''}`;
}
