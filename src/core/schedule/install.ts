/**
 * Puts `onecrew schedule tick` into the operating system's own scheduler, every 15 minutes, so jobs run without a
 * terminal open. The tick itself decides what is due, so the system entry never changes when jobs are added.
 *
 * Each system gets a plan (files to write, commands to run) that can be printed before anything changes.
 */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, posix, win32 } from 'node:path';
import { workspaceId } from '../paths.ts';
import { stateDir } from './check-run.ts';
import { onecrewEntry } from '../entry.ts';

export interface InstallPlan {
  system: 'windows' | 'launchd' | 'systemd' | 'cron';
  name: string;
  /** utf16: Task Scheduler's XML is read as UTF-16. */
  files: { path: string; text: string; utf16?: boolean }[];
  /** Commands to run after the files exist, each an argument list (no shell). */
  commands: string[][];
  /** Removes it again. */
  removeFiles: string[];
  removeCommands: string[][];
  /** For cron: the line added to (or removed from) the user's crontab. */
  cronLine?: string;
}

export interface InstallTarget {
  root: string;
  node: string;
  entry: string;
  /** Where its own launcher and log go (onecrew's data folder for this repository). */
  stateDir: string;
  platform?: NodeJS.Platform;
  home?: string;
  /** Whether `systemctl --user` works here; decided by the caller. */
  systemdUser?: boolean;
}

const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

/** A percent sign starts a specifier in a systemd unit, and a new line in a crontab. */
const unitText = (s: string): string => s.replace(/%/g, '%%');

export function planInstall(t: InstallTarget): InstallPlan {
  const platform = t.platform ?? process.platform;
  // Paths follow the system the plan is for, not the one building it.
  const join = platform === 'win32' ? win32.join : posix.join;
  const home = t.home ?? homedir();
  const id = workspaceId(t.root);
  const log = join(t.stateDir, 'tick.log');
  const tick = [t.node, t.entry, '-C', t.root, 'schedule', 'tick'];

  if (platform === 'win32') {
    // A task in the person's own session shows a console window; `conhost --headless` runs node with none. There is no
    // shell in between (Task Scheduler's VBScript and cmd launchers failed under it), so the tick writes its own log.
    // The task is defined in XML: schtasks' /TR is limited to 261 characters, and its defaults skip runs on battery.
    const xmlPath = join(t.stateDir, 'task.xml');
    const name = `onecrew\\schedule-${id}`;
    const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const args = ['--headless', ...[...tick, '--log', log].map((a) => (/[\s"]/.test(a) ? q(a) : a))].join(' ');
    const start = new Date(Date.now() + 60_000).toISOString().slice(0, 19);
    const xml = [
      '<?xml version="1.0" encoding="UTF-16"?>',
      '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
      `  <RegistrationInfo><Description>${x(`Runs onecrew's scheduled jobs for ${t.root}. Written by onecrew schedule install.`)}</Description></RegistrationInfo>`,
      `  <Triggers><TimeTrigger><StartBoundary>${start}</StartBoundary><Enabled>true</Enabled><Repetition><Interval>PT15M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition></TimeTrigger></Triggers>`,
      '  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>',
      '  <Settings>',
      '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
      '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
      '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
      '    <StartWhenAvailable>true</StartWhenAvailable>',
      '    <ExecutionTimeLimit>PT4H</ExecutionTimeLimit>',
      '    <Enabled>true</Enabled>',
      '  </Settings>',
      `  <Actions Context="Author"><Exec><Command>conhost.exe</Command><Arguments>${x(args)}</Arguments></Exec></Actions>`,
      '</Task>', '',
    ].join('\r\n');
    return {
      system: 'windows', name,
      files: [{ path: xmlPath, text: xml, utf16: true }],
      commands: [['schtasks', '/Create', '/F', '/TN', name, '/XML', xmlPath]],
      removeFiles: [xmlPath],
      removeCommands: [['schtasks', '/Delete', '/F', '/TN', name]],
    };
  }

  if (platform === 'darwin') {
    const label = `os.onecrew.schedule.${id}`;
    const plist = join(home, 'Library', 'LaunchAgents', `${label}.plist`);
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      `<key>Label</key><string>${label}</string>`,
      `<key>ProgramArguments</key><array>${tick.map((a) => `<string>${esc(a)}</string>`).join('')}</array>`,
      '<key>StartInterval</key><integer>900</integer>',
      '<key>RunAtLoad</key><true/>',
      `<key>StandardOutPath</key><string>${esc(log)}</string>`,
      `<key>StandardErrorPath</key><string>${esc(log)}</string>`,
      '</dict></plist>', '',
    ].join('\n');
    const domain = `gui/${process.getuid?.() ?? 501}`;
    return {
      system: 'launchd', name: label,
      files: [{ path: plist, text }],
      commands: [['launchctl', 'bootout', `${domain}/${label}`], ['launchctl', 'bootstrap', domain, plist]],
      removeFiles: [plist],
      removeCommands: [['launchctl', 'bootout', `${domain}/${label}`]],
    };
  }

  const exec = tick.map((a) => (/[\s"']/.test(a) ? q(a) : a)).join(' ');
  if (t.systemdUser) {
    const unit = `onecrew-schedule-${id}`;
    const dir = join(home, '.config', 'systemd', 'user');
    return {
      system: 'systemd', name: unit,
      files: [
        { path: join(dir, `${unit}.service`), text: `[Unit]\nDescription=onecrew scheduled jobs for ${t.root}\n\n[Service]\nType=oneshot\nExecStart=${unitText(exec)}\nStandardOutput=append:${unitText(log)}\nStandardError=append:${unitText(log)}\n` },
        // Persistent: a timer missed while the machine was off fires once at the next boot.
        { path: join(dir, `${unit}.timer`), text: `[Unit]\nDescription=Run onecrew scheduled jobs every 15 minutes\n\n[Timer]\nOnCalendar=*:0/15\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n` },
      ],
      commands: [['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'enable', '--now', `${unit}.timer`]],
      removeFiles: [join(dir, `${unit}.service`), join(dir, `${unit}.timer`)],
      removeCommands: [['systemctl', '--user', 'disable', '--now', `${unit}.timer`], ['systemctl', '--user', 'daemon-reload']],
    };
  }
  return {
    system: 'cron', name: `onecrew-schedule ${id}`,
    files: [], commands: [], removeFiles: [], removeCommands: [],
    cronLine: `*/15 * * * * ${`${exec} >> ${q(log)} 2>&1`.replace(/%/g, '\\%')} # onecrew-schedule ${id}`,
  };
}

/** The plan for this computer: which scheduler it has, and where this copy of onecrew is. */
export function planHere(root: string, o: { home?: string; node?: string; entry?: string } = {}): InstallPlan {
  const systemdUser = process.platform === 'linux' && spawnSync('systemctl', ['--user', 'is-system-running'], { windowsHide: true, encoding: 'utf8' }).status !== null
    && spawnSync('systemctl', ['--user', 'show-environment'], { windowsHide: true, stdio: 'ignore' }).status === 0;
  return planInstall({ root, node: o.node ?? process.execPath, entry: o.entry ?? onecrewEntry(), stateDir: stateDir(root, o.home), systemdUser });
}

/** A command, its output, and whether it is allowed to fail (removing what is not there). */
function run(cmd: string[], mayFail: boolean): string {
  const r = spawnSync(cmd[0] as string, cmd.slice(1), { encoding: 'utf8', windowsHide: true });
  if (!mayFail && (r.error || r.status !== 0)) throw new Error(`${cmd.join(' ')} failed: ${(r.stderr || r.stdout || r.error?.message || '').trim()}`);
  return r.stdout ?? '';
}

/**
 * The person's own crontab. An empty one is said in words by each cron; anything else that goes wrong is an error, since
 * what is read here is written back and a table taken for empty would be lost.
 */
function crontab(): string {
  const r = spawnSync('crontab', ['-l'], { windowsHide: true, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (r.status === 0) return r.stdout;
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') throw new Error('this computer has neither systemd for your account nor cron, so nothing here can start jobs by itself. Install cron, or keep this running: onecrew schedule serve');
  const said = (r.stderr || r.error?.message || '').trim();
  if (/no crontab for|can't open .*no such file/i.test(said)) return '';
  throw new Error(`your crontab could not be read, so nothing was changed: ${said || `exit ${r.status}`}`);
}

function writeCrontab(text: string): void {
  const r = spawnSync('crontab', ['-'], { windowsHide: true, input: text, encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`crontab could not be written: ${(r.stderr || r.error?.message || '').trim()}`);
}

export function applyInstall(p: InstallPlan): void {
  for (const f of p.files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.utf16 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(f.text, 'utf16le')]) : f.text);
  }
  if (p.system === 'launchd') run(p.commands[0] as string[], true);
  for (const c of p.system === 'launchd' ? p.commands.slice(1) : p.commands) run(c, false);
  if (p.cronLine) {
    const marker = p.cronLine.slice(p.cronLine.lastIndexOf('# '));
    const kept = crontab().split('\n').filter((l) => l.trim() && !l.endsWith(marker));
    writeCrontab(`${[...kept, p.cronLine].join('\n')}\n`);
  }
}

export function applyUninstall(p: InstallPlan): void {
  for (const c of p.removeCommands) run(c, true);
  for (const f of p.removeFiles) if (existsSync(f)) rmSync(f);
  if (p.cronLine) {
    const marker = p.cronLine.slice(p.cronLine.lastIndexOf('# '));
    const before = crontab();
    const kept = before.split('\n').filter((l) => l.trim() && !l.endsWith(marker));
    if (kept.join('\n') !== before.trim()) writeCrontab(kept.length ? `${kept.join('\n')}\n` : '');
  }
}

/** Whether this repository's tick is in the system scheduler. */
export function installed(p: InstallPlan): boolean {
  if (p.system === 'windows') return spawnSync('schtasks', ['/Query', '/TN', p.name], { windowsHide: true }).status === 0;
  if (p.cronLine) { try { return crontab().includes(p.cronLine.slice(p.cronLine.lastIndexOf('# '))); } catch { return false; } }
  return p.files.every((f) => existsSync(f.path) && (f.utf16 || readFileSync(f.path, 'utf8') === f.text));
}

/** The same answer without holding up the program that asks: a page waits for it, nothing else does. */
export async function ticking(root: string, home?: string): Promise<boolean> {
  const ask = (cmd: string, args: string[]): Promise<string | undefined> => new Promise((ok) => execFile(cmd, args, { windowsHide: true, timeout: 10_000 }, (e, out) => ok(e ? undefined : String(out))));
  const t = { root, node: process.execPath, entry: onecrewEntry(), stateDir: stateDir(root, home) };
  if (process.platform === 'win32') return await ask('schtasks', ['/Query', '/TN', planInstall(t).name]) !== undefined;
  if (process.platform === 'darwin') return existsSync(planInstall(t).files[0]!.path);
  if (planInstall({ ...t, systemdUser: true }).files.every((f) => existsSync(f.path))) return true;
  return (await ask('crontab', ['-l']))?.includes(`# ${planInstall(t).name}`) === true;
}
