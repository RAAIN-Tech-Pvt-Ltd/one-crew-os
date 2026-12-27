/**
 * `onecrew company drive`: the company Drive layout, who may open what, setting it up, and writing records into it. It works against the stand-in Drive until the company connects its own (ONECREW_DRIVE_KEY).
 */
import { employees, resolve as resolvePerson } from '../company/people.ts';
import { withRecords } from '../company/records.ts';
import { minutesOf, sessionsOf, weekOf } from '../company/time.ts';
import type { DriveApi } from './api.ts';
import { describe, index, mayOpen, passes, type Person } from './access.ts';
import { setUp, writeSheet } from './company-drive.ts';
import { GoogleDrive } from './google.ts';
import { companyLayout, structureOf } from './grants.ts';
import { depthOf, readConfig, writeConfig, type DriveConfig, type Expanded } from './layout.ts';
import { StandInDrive } from './standin.ts';
import { companyFile } from '../company/home.ts';

export const DRIVE_HELP = `onecrew company drive layout [--as <id>]   the company Drive's folders, what each holds and who may open or change it; with --as, what that person may open
onecrew company drive status   which Drive is connected (the stand-in until ONECREW_DRIVE_KEY names a service account key) and which folders are set up
onecrew company drive setup [--root <folder-id>]   create the layout's missing folders under the folder the company shared with OneCrew; nothing that exists is renamed, moved or removed
onecrew company drive map <key> <folder-id>   use an existing folder for a layout key (company/legal, hr/timeclock, departments/engineering ...)
onecrew company drive files --as <id>   every file that person may open, checked against the layout and the Drive's own sharing
onecrew company drive check <file-id> --as <id> [--write]   whether that person may open (or change) one file now, and why
onecrew company drive export timeclock [--week <date>] --as <id>   write the week's hours as a Sheet in People (HR) > Timeclock`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };

/** The connected Drive: Google when the company gave a key, the stand-in otherwise. */
export function connect(root: string, _config: DriveConfig, env: NodeJS.ProcessEnv = process.env): DriveApi {
  const google = GoogleDrive.fromEnv(env);
  if (google) return google;
  const domains = employees(root).map((e) => e.email.split('@')[1]).filter(Boolean) as string[];
  const domain = domains.sort((a, b) => domains.filter((d) => d === b).length - domains.filter((d) => d === a).length)[0] ?? 'example.com';
  return new StandInDrive(companyFile(root, '.onecrew', 'drive-standin.json'), [{ type: 'domain', role: 'writer', domain }]);
}

/** The company Drive with its layout, once a folder is mapped; nothing when the company has set none up. */
export function driveOf(root: string, env: NodeJS.ProcessEnv = process.env): { api: DriveApi; config: DriveConfig; layout: Expanded[] } | undefined {
  const config = readConfig(root);
  return Object.keys(config.folders).length ? { api: connect(root, config, env), config, layout: companyLayout(root, config) } : undefined;
}

export function person(root: string, who: string | undefined): Person {
  if (!who) throw new Error('say who with --as <employee id>');
  // Someone offboarded is still found, so the answer says they may open nothing rather than that they are unknown.
  const r = resolvePerson(root, who)?.employee ?? employees(root).find((e) => e.id === who || e.login === who);
  if (!r) throw new Error(`${who} is not in the employee registry: onecrew company people list`);
  return r;
}

export async function driveCommand(args: string[], root: string, out: (t: string) => void, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [sub = 'layout', first, second] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1]!.startsWith('--') && args[i - 1] !== '--write'));
  try {
    const config = readConfig(root);
    const people = employees(root);
    const layout = structureOf(root, config);
    if (sub === 'layout') {
      const p = flag(args, 'as') ? person(root, flag(args, 'as')) : undefined;
      for (const e of layout) {
        const depth = depthOf(layout, e);
        const mark = p ? (passes(e.write, p, e.key.split('/').pop()) ? 'edit' : passes(e.read, p, e.key.split('/').pop()) ? 'open' : '—   ') + '  ' : '';
        out(`${mark}${'  '.repeat(depth)}${e.name.padEnd(28 - depth * 2)} ${e.sensitivity.padEnd(10)} open: ${describe(e.read)}; edit: ${describe(e.write)}${config.folders[e.key] ? '' : '  (not set up)'}`);
        for (const f of e.files ?? []) out(`${p ? '      ' : ''}${'  '.repeat(depth + 1)}${f.name} (${f.type}): ${f.what}`);
      }
      return 0;
    }
    if (sub === 'status') {
      const api = connect(root, config, env);
      const set = layout.filter((e) => config.folders[e.key]).length;
      out(api.kind === 'google' ? `connected: the company's Google Drive, as ${(api as GoogleDrive).account}` : 'connected: the stand-in Drive (.onecrew/drive-standin.json); the company connects its own with ONECREW_DRIVE_KEY');
      out(`${set} of ${layout.length} folders set up${set < layout.length ? ': onecrew company drive setup' : ''}`);
      return 0;
    }
    if (sub === 'map') {
      if (!first || !second) { out('usage: onecrew company drive map <key> <folder-id>'); return 2; }
      if (!layout.some((e) => e.key === first)) { out(`no layout key ${first}; see onecrew company drive layout`); return 1; }
      writeConfig(root, { ...config, folders: { ...config.folders, [first]: second } });
      out(`${first} is folder ${second}`);
      return 0;
    }
    const api = connect(root, config, env);
    if (sub === 'setup') {
      const top = flag(args, 'root') ?? config.root ?? (api instanceof StandInDrive ? api.root().id : undefined);
      if (!top) { out('say which folder the company shared with OneCrew: onecrew company drive setup --root <folder-id>'); return 2; }
      const r = await setUp(api, layout, { ...config, backend: api.kind }, top);
      writeConfig(root, r.config);
      out(`made ${r.made.length} folder(s), kept ${r.kept.length} that were there${r.made.length ? `: ${r.made.join(', ')}` : ''}`);
      return 0;
    }
    if (sub === 'files') {
      const p = person(root, flag(args, 'as'));
      const list = await index(api, layout, config, p);
      for (const { entry, file } of list) out(`${file.id}  ${entry.padEnd(30)} ${file.name}`);
      if (!list.length) out(`${p.id} may open no files yet`);
      return 0;
    }
    if (sub === 'check') {
      if (!first) { out('usage: onecrew company drive check <file-id> --as <id> [--write]'); return 2; }
      const v = await mayOpen(api, layout, config, person(root, flag(args, 'as')), first, args.includes('--write'));
      out(`${v.ok ? 'yes' : 'no'}: ${v.why}`);
      return v.ok ? 0 : 1;
    }
    if (sub === 'export' && first === 'timeclock') {
      const p = person(root, flag(args, 'as'));
      const week = weekOf(flag(args, 'week') ?? new Date().toISOString().slice(0, 10));
      const rows: (string | number)[][] = [['employee', 'date', 'in', 'out', 'minutes', 'project']];
      withRecords(root, ['attendance', 'timesheets'], (store) => {
        for (const e of people) for (const s of sessionsOf(store, e.id, week)) rows.push([e.id, s.in.slice(0, 10), s.in, s.out ?? '', minutesOf(s), s.project ?? '']);
      });
      const r = await writeSheet(api, layout, config, p, 'hr/timeclock', `Timeclock ${week}`, rows);
      out(`${r.made ? 'made' : 'updated'} ${r.file.name} in People (HR) > Timeclock: ${rows.length - 1} session(s)`);
      return 0;
    }
    out(DRIVE_HELP);
    return 2;
  } catch (e) { out((e as Error).message); return 1; }
}
