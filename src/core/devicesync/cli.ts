/** `onecrew sync export|import` moves a person's state by file; `sync cloud` and `sync now` keep devices in step through a shared store. */
import { readNamed, writeNamed } from '../named-file.ts';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { apply, collect, pack, plan, unpack, type Choice } from './archive.ts';
import { folderTransport, readCloud, syncNow, writeCloud, type SyncTransport } from './cloud.ts';

export const SYNC_HELP = `onecrew sync push|pull|status [--dir <folder>] [--force]   this repository's work map, handoffs and settings, encrypted, through your onecrew account
onecrew sync export <file>   write what belongs to you (settings, accounts without secrets, usage, history) to one file
onecrew sync import <file> [--dry-run] [--keep|--take]   read it on another computer; the plan is shown first, a differing setting is left alone unless you say --keep or --take
onecrew sync cloud on [--folder <dir>] [--device <name>] | off | status   keep this device in step with your others
onecrew sync now [--keep|--take]   read your other devices' state, then share this one's; a differing setting is left alone unless you say
Cloud sync is always encrypted and needs ONECREW_SYNC_PASSPHRASE, the same on every device. The hosted platform is not live yet: use a folder every device reaches (a shared drive).
A passphrase encrypts the file: set ONECREW_SYNC_PASSPHRASE (it is not taken as an argument, so it stays out of your shell history). Secrets, licenses and tokens never travel; sign in again on the new computer.`;

export function syncCommand(args: string[], home: string, out: (t: string) => void, now: number = Date.now(), env: NodeJS.ProcessEnv = process.env, store?: SyncTransport): number {
  const [sub, file] = args;
  const pass = env.ONECREW_SYNC_PASSPHRASE || undefined;
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  try {
    if (sub === 'cloud') {
      const s = readCloud(home);
      if (file === 'on') {
        const folder = flag('--folder');
        const next = { ...s, on: true, ...(flag('--device') ? { device: flag('--device')! } : {}), ...(folder ? { folder: resolve(folder) } : {}) };
        writeCloud(home, next);
        out(`Cloud sync is on for ${next.device}${next.folder ? `, through ${next.folder}` : ''}. Run onecrew sync now, or leave it to the background service every 15 minutes.`);
        if (!next.folder && !store) out('No folder is set, and the hosted platform is not live yet: add --folder <dir> for a folder every device reaches.');
        if (!pass) out('Set ONECREW_SYNC_PASSPHRASE, the same on every device: nothing is shared without it.');
        return 0;
      }
      if (file === 'off') { writeCloud(home, { ...s, on: false }); out('Cloud sync is off. Nothing is read from or put in the store.'); return 0; }
      if (file === 'status' || file === undefined) {
        out(`Cloud sync is ${s.on ? 'on' : 'off'} for ${s.device}${s.folder ? `, through ${s.folder}` : ''}; ${s.lastSync ? `last synced ${new Date(s.lastSync).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never synced'}.`);
        return 0;
      }
      out(SYNC_HELP);
      return 2;
    }
    if (sub === 'now') {
      if (args.includes('--keep') && args.includes('--take')) { out('say --keep or --take, not both'); return 2; }
      const s = readCloud(home);
      if (!s.on) { out('Cloud sync is off: turn it on with onecrew sync cloud on --folder <dir>. Nothing was read or shared.'); return 1; }
      const transport = store ?? (s.folder ? folderTransport(s.folder) : undefined);
      if (!transport) { out('No store: the hosted platform is not live yet. Set a folder every device reaches: onecrew sync cloud on --folder <dir>'); return 1; }
      const choice: Choice | undefined = args.includes('--take') ? 'take' : args.includes('--keep') ? 'keep' : undefined;
      const r = syncNow(home, transport, pass, now, choice);
      for (const p of r.pulled) for (const i of p.items.filter((x) => x.action !== 'same')) out(`${p.device}: ${i.action.padEnd(8)} ${i.path}: ${i.detail}`);
      out(`Read ${r.pulled.length} other device(s), wrote ${r.written} file(s) here, shared ${r.pushed} file(s), encrypted.${r.conflicts.length ? ` ${r.conflicts.length} setting file(s) differ and were left as they are here: run again with --keep to say so, or --take to use the other device's.` : ''}`);
      return r.conflicts.length ? 3 : 0;
    }
    if (sub === 'export') {
      if (!file) { out(SYNC_HELP); return 2; }
      if (existsSync(file) && !args.includes('--force')) { out(`${file} already exists; choose another name, or add --force to replace it`); return 1; }
      const entries = collect(home);
      writeNamed(file, pack(entries, now, pass));
      out(`Wrote ${entries.length} file(s) to ${file}${pass ? ', encrypted' : ' (not encrypted: set ONECREW_SYNC_PASSPHRASE to encrypt it)'}. No token, license or secret is in it.`);
      return 0;
    }
    if (sub === 'import') {
      if (!file) { out(SYNC_HELP); return 2; }
      if (args.includes('--keep') && args.includes('--take')) { out('say --keep or --take, not both'); return 2; }
      const choice: Choice | undefined = args.includes('--take') ? 'take' : args.includes('--keep') ? 'keep' : undefined;
      if (!existsSync(file)) { out(`no file at ${file}`); return 1; }
      const items = plan(home, unpack(readNamed(file), pass), choice);
      for (const i of items) out(`${i.action.padEnd(8)} ${i.path}: ${i.detail}`);
      const conflicts = items.filter((i) => i.action === 'conflict');
      if (args.includes('--dry-run')) { out('Dry run: nothing was written.'); return 0; }
      const written = apply(home, items);
      out(`Wrote ${written} file(s).${conflicts.length ? ` ${conflicts.length} setting(s) differ and were left as they are here: run again with --keep to say so, or --take to use the file's.` : ''}`);
      return conflicts.length ? 3 : 0;
    }
    out(SYNC_HELP);
    return 2;
  } catch (e) {
    out((e as Error).message);
    return 1;
  }
}
