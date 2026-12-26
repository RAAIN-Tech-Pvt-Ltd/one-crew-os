/**
 * `onecrew uninstall`: the one way to take the product out of a repository and off this computer's records of it, whole
 * or part by part. What it wrote into the repository is the standards kit's own removal; the rest is here.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentOpsStore } from './agentops/store.ts';
import { Client, shutdownDaemon } from './daemon/client.ts';
import { dataHome, workspaceId, workspacePaths } from './paths.ts';
import { applyUninstall, installed, planInstall } from './schedule/install.ts';
import { stateDir } from './schedule/run.ts';
import { BACKUP, planUninstall, uninstallStandards, type UninstallStep } from './standards/uninstall.ts';
import { onecrewEntry } from '../ui/engine.ts';
import { LAUNCHERS } from '../ui/shortcut.ts';

export interface Part {
  id: string;
  title: string;
  /** What it would do, as the plan says it. */
  does: string;
  /** Shared by every repository on this computer: never removed unless chosen by name. */
  shared?: boolean;
  run: () => Promise<void> | void;
}

export interface Where { root: string; workspace: string; home?: string; userHome?: string; now?: Date }

export interface IO { out: (text: string) => void; ask: ((question: string) => Promise<string>) | null }

/** The status lines this product set in Claude's settings, for this computer's own folder and each account's. */
function statusLines(home: string, userHome: string): string[] {
  const folders = [join(userHome, '.claude'), ...new AgentOpsStore(join(home, 'agentops')).accounts().flatMap((a) => (a.configDir ? [a.configDir] : []))];
  return [...new Set(folders.map((f) => join(f, 'settings.json')))].filter((file) => {
    try { return String((JSON.parse(readFileSync(file, 'utf8')) as { statusLine?: { command?: string } }).statusLine?.command ?? '').startsWith('onecrew capacity record'); } catch { return false; }
  });
}

/** The parts present, in the order they are removed: what is running first, so nothing writes while its files go. */
export async function uninstallParts(w: Where): Promise<Part[]> {
  const home = w.home ?? dataHome();
  const userHome = w.userHome ?? homedir();
  const parts: Part[] = [];

  const running = await Client.open(w.workspace, { autostart: false }).catch(() => null);
  if (running) {
    running.close();
    parts.push({ id: 'services', title: 'Running projects and web screen', does: 'stopped', run: async () => {
      const client = await Client.open(w.workspace, { autostart: false });
      try { await shutdownDaemon(client, { stopServices: true, endSession: true }); } finally { client.close(); }
    } });
  }

  const scheduled = planInstall({ root: w.root, node: process.execPath, entry: onecrewEntry(), stateDir: stateDir(w.root, home), home: userHome });
  if (existsSync(stateDir(w.root, home)) && installed(scheduled)) {
    parts.push({ id: 'schedule', title: 'Scheduled jobs', does: 'removed from the system scheduler', run: () => applyUninstall(scheduled) });
  }

  const backup = join(w.root, BACKUP, (w.now ?? new Date()).toISOString().replace(/[:.]/g, '-'));
  const shortcuts = LAUNCHERS.filter((l) => existsSync(join(w.root, l.file)) && readFileSync(join(w.root, l.file), 'utf8') === l.content).map((l) => l.file);
  if (shortcuts.length) parts.push({ id: 'shortcuts', title: 'Deck shortcuts', does: `${shortcuts.join(', ')} deleted`, run: () => { for (const f of shortcuts) rmSync(join(w.root, f)); } });

  const pane = join(home, 'agentpane', createHash('sha256').update(resolve(w.root).toLowerCase()).digest('hex').slice(0, 16));
  const records = [workspacePaths(w.workspace, home).dir, pane, join(home, 'schedules', workspaceId(w.root))].filter((d) => existsSync(d));
  if (records.length) parts.push({ id: 'data', title: 'History on this computer', does: 'settings, AI chats and logs, deleted for good', run: () => { for (const d of records) rmSync(d, { recursive: true, force: true }); } });

  // Settings the person made, which the kit's own record does not cover.
  const own = join(w.root, '.onecrew');
  const mine = (): string[] => (existsSync(own) ? readdirSync(own).filter((n) => !['README.md', 'standards.json', 'standards.lock.json'].includes(n)) : []);
  if (mine().length) parts.push({ id: 'config', title: 'Your OneCrew settings', does: `${mine().join(', ')} moved to ${BACKUP}/`, run: () => {
    for (const name of mine()) {
      mkdirSync(join(backup, '.onecrew'), { recursive: true });
      cpSync(join(own, name), join(backup, '.onecrew', name), { recursive: true });
      rmSync(join(own, name), { recursive: true, force: true });
    }
    if (existsSync(own) && !readdirSync(own).length) rmSync(own, { recursive: true });
  } });

  const lines = statusLines(home, userHome);
  const settings = ['agentops', 'theme.json', 'tabs.json', 'command-usage.json'].map((n) => join(home, n)).filter((p) => existsSync(p));
  if (lines.length || settings.length) parts.push({ id: 'shared', title: 'Accounts, theme and tab order', does: 'used by ALL your repositories, deleted for good', shared: true, run: () => {
    for (const file of lines) {
      const { statusLine: _gone, ...rest } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(file, `${JSON.stringify(rest, null, 2)}\n`);
    }
    for (const p of settings) rmSync(p, { recursive: true, force: true });
  } });
  return parts;
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

const count = (s: UninstallStep): string => [
  s.remove.length ? `${files(s.remove.length)} deleted` : '',
  s.edit.length ? `OneCrew lines removed from ${files(s.edit.length)}` : '',
  s.backup.length ? `${s.backup.length} of yours moved to ${BACKUP}/` : '',
  s.keep.length ? `${s.keep.length} left in place` : '',
].filter(Boolean).join(', ') || 'nothing to do';

export const UNINSTALL_USAGE = 'uninstall [--full] [--keep part,part] [--shared] [--yes]';

interface Row { id: string; title: string; does: string; paths: string[]; shared: boolean }

/** The checklist of a custom uninstall: switch any part as often as wanted, then continue. */
async function pick(rows: Row[], keep: Set<string>, io: IO): Promise<boolean> {
  for (;;) {
    io.out('\nChoose what to remove      [x] remove   [ ] keep\n');
    rows.forEach((r, i) => io.out(`  ${String(i + 1).padStart(2)}  [${keep.has(r.id) ? ' ' : 'x'}]  ${r.title.padEnd(34)}${r.does}`));
    io.out('\n  2 5        tick or untick parts 2 and 5\n  all, none  tick or untick everything\n  files 2    list what part 2 touches\n  q          cancel');
    const typed = (await io.ask!('Your choice (Enter continues): ')).trim().toLowerCase();
    if (!typed) return true;
    if (typed === 'q' || typed === 'cancel') return false;
    if (typed === 'all') { keep.clear(); continue; }
    if (typed === 'none') { for (const r of rows) keep.add(r.id); continue; }
    const shows = /^files\s+(\d+)$/.exec(typed);
    const numbers = (shows ? shows[1]! : typed).split(/[\s,]+/).map(Number);
    if (numbers.some((n) => !rows[n - 1])) { io.out(`  type numbers from 1 to ${rows.length}`); continue; }
    for (const n of numbers) {
      const row = rows[n - 1]!;
      if (shows) io.out(row.paths.length ? row.paths.map((p) => `      ${p}`).join('\n') : '      (no files in the repository)');
      else if (!keep.delete(row.id)) keep.add(row.id);
    }
  }
}

export async function uninstall(args: string[], where: Where, io: IO): Promise<number> {
  // One moment for the whole run, so every backup lands in one folder.
  const w: Where = { ...where, now: where.now ?? new Date() };
  const yes = args.includes('--yes');
  let full = args.includes('--full');
  let shared = args.includes('--shared');
  const at = args.indexOf('--keep');
  const keep = new Set(at < 0 ? [] : (args[at + 1] ?? '').split(',').filter(Boolean));
  const odd = args.filter((a, i) => !['--yes', '--full', '--shared', '--keep'].includes(a) && !(at >= 0 && i === at + 1));
  if (odd.length) { io.out(`usage: onecrew ${UNINSTALL_USAGE}`); return 2; }

  const machine = await uninstallParts(w);
  const kit = (o: { full: boolean; keep: string[] }): UninstallStep[] => (existsSync(join(w.root, '.onecrew', 'standards.lock.json')) ? planUninstall(w.root, o) : []);
  const everyKit = kit({ full: true, keep: [] }).filter((s) => s.id !== 'settings');
  // What is shared can still be removed after the repository itself is clean.
  const only = !machine.some((p) => !p.shared) && !everyKit.length;
  if (only && !(machine.length && (shared || io.ask))) { io.out('Nothing of OneCrew OS is set up for this folder.'); return 0; }

  const rows: Row[] = [
    ...everyKit.map((s) => ({ id: s.id, title: s.title, does: count(s), paths: [...s.remove, ...s.edit, ...s.backup, ...s.keep], shared: false })),
    ...machine.map((p) => ({ id: p.id, title: p.title, does: p.does, paths: [], shared: Boolean(p.shared) })),
  ];
  const interactive = !full && !keep.size && !yes;
  if (interactive) {
    if (!io.ask) { io.out(`say what to remove: onecrew ${UNINSTALL_USAGE}`); return 2; }
    io.out(`\nOneCrew OS · Uninstall\n${'─'.repeat(64)}\nFrom ${resolve(w.root)}\n`);
    if (only) io.out('This project is already clean. Only what all your projects share is left.\n');
    io.out('  1) Full     everything for this repository; files you edited are backed up');
    io.out('  2) Custom   you tick what to remove');
    let how = '';
    for (;;) {
      how = (await io.ask('Type 1 or 2 (Enter cancels): ')).trim().toLowerCase();
      if (!how || /^(1|2|f|full|c|custom|q|n|no|cancel)$/.test(how)) break;
      io.out('  Please type 1 or 2.');
    }
    if (!/^(1|2|f|full|c|custom)$/.test(how)) { io.out('Nothing was removed.'); return 0; }
    full = true;
    let custom = /^(2|c|custom)$/.test(how);
    // What other repositories use too starts unticked.
    if (!shared) for (const r of rows) if (r.shared) keep.add(r.id);
    if (!custom && !shared && rows.some((r) => r.shared)) {
      io.out('\nYour AI accounts, theme and tab order are used by all your projects.');
      if (/^y(es)?$/i.test((await io.ask('Remove them too? (y/n, Enter = no) ')).trim())) keep.delete('shared');
    }
    for (;;) {
      if (custom && !(await pick(rows, keep, io))) { io.out('nothing was removed'); return 0; }
      // Records cannot go from under a service that is still writing them.
      if (keep.has('services')) keep.add('data');
      io.out('\nWill be removed:');
      for (const r of rows.filter((x) => !keep.has(x.id))) io.out(`  - ${r.title.padEnd(34)}${r.does}`);
      const staying = rows.filter((x) => keep.has(x.id));
      if (staying.length) io.out(`Will be kept:\n${staying.map((r) => `  + ${r.title}`).join('\n')}`);
      if (staying.length === rows.length) io.out('Nothing is ticked.');
      let go = '';
      for (;;) {
        go = (await io.ask('Uninstall now? y = yes · back = change · Enter = cancel: ')).trim().toLowerCase();
        if (!go || /^(y|yes|n|no|back|q|cancel)$/.test(go)) break;
        io.out('  Please type y, back, or press Enter.');
      }
      if (/^y(es)?$/.test(go)) break;
      if (go !== 'back') { io.out('Nothing was removed.'); return 0; }
      custom = true;
    }
    shared = rows.some((r) => r.shared && !keep.has(r.id));
    keep.delete('shared');
  }

  // Records cannot go from under a service that is still writing them.
  if (keep.has('services')) keep.add('data');

  const kitKeep = [...keep].filter((id) => everyKit.some((s) => s.id === id));
  const unknown = [...keep].filter((id) => !kitKeep.includes(id) && !['services', 'schedule', 'shortcuts', 'data', 'config'].includes(id));
  if (unknown.length) { io.out(`no part '${unknown.join(', ')}' is set up here`); return 2; }
  const steps = kit({ full, keep: kitKeep });
  const chosen = machine.map((p) => ({ part: p, kept: p.shared ? !shared : keep.has(p.id) }));
  const early = chosen.filter((c) => ['services', 'schedule'].includes(c.part.id));
  const late = chosen.filter((c) => !early.includes(c));

  if (!interactive) {
    io.out('Plan:');
    for (const c of early) io.out(`  ${c.kept ? 'keep  ' : 'remove'}  ${c.part.title} [${c.part.id}]: ${c.kept ? c.part.does.replace(/, deleted for good$/, '') : c.part.does}`);
    for (const s of steps) io.out(`  ${s.status === 'kept' ? 'keep  ' : 'remove'}  ${s.title} [${s.id}]: ${count(s)}`);
    for (const c of late) io.out(`  ${c.kept ? 'keep  ' : 'remove'}  ${c.part.title} [${c.part.id}]: ${c.kept ? c.part.does.replace(/, deleted for good$/, '') : c.part.does}`);
    if (!yes) {
      if (!io.ask) { io.out('confirm with --yes'); return 2; }
      if (!/^y(es)?$/i.test((await io.ask('Uninstall as planned? [y/N] ')).trim())) { io.out('nothing was removed'); return 0; }
    }
  } else io.out('');

  const total = chosen.length + steps.length;
  let n = 0;
  let failed = false;
  const say = (status: string, title: string, more = '') => io.out(`[${++n}/${total}] ${status.padEnd(7)} ${title}${more ? `: ${more}` : ''}`);
  const runPart = async ({ part, kept }: { part: Part; kept: boolean }) => {
    if (failed) return say('not run', part.title);
    if (kept) return say('kept', part.title);
    try { await part.run(); say('done', part.title); } catch (err) { failed = true; say('failed', part.title, (err as Error).message); }
  };
  for (const c of early) await runPart(c);
  if (steps.length && !failed) {
    const r = uninstallStandards(w.root, { full, keep: kitKeep, now: w.now }, (s) => {
      say(s.status === 'planned' ? 'not run' : s.status, s.title, s.note ?? (s.status === 'done' ? count(s) : ''));
      if (s.status === 'done') for (const path of s.keep) io.out(`        left (yours, or changed by you): ${path}`);
    });
    failed = r.steps.some((s) => s.status === 'failed');
  } else for (const s of steps) say('not run', s.title);
  for (const c of late) await runPart(c);
  // Only what this run saved is reported; an older backup folder is not this run's news.
  const saved = `${BACKUP}/${w.now!.toISOString().replace(/[:.]/g, '-')}`;
  if (existsSync(join(w.root, saved))) io.out(`\nCopies of your own files were saved in ${saved}\nDelete that folder when you no longer need them.`);
  io.out(failed ? '\nStopped at the failed step. Fix it and run the command again.' : '\nDone. To set it up again, type: onecrew setup');
  return failed ? 1 : 0;
}
