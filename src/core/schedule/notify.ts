/**
 * Telling the person what a job did. A run that matches the job's `notify` setting leaves one notice in
 * `notices.jsonl` of the schedule's state folder; the deck and the web show the unread ones, `schedule notices` lists
 * and clears them, and a job may also ask for a desktop notification. The same failure is told once, not once per
 * retry: an identical notice inside six hours of the last one is dropped. Email and Slack belong to the paid
 * integrations module and are not here.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { RunRecord } from './run.ts';
import type { Job } from './schedule.ts';

export const NOTIFY = ['always', 'findings', 'failure', 'never'] as const;
export type NotifyMode = (typeof NOTIFY)[number];
export const DEFAULT_NOTIFY: NotifyMode = 'findings';
const REPEAT_MS = 6 * 3_600_000;
const KEEP = 200;

export interface Notice { at: number; job: string; outcome: RunRecord['outcome']; text: string; read?: boolean }

export function wants(mode: NotifyMode, outcome: RunRecord['outcome']): boolean {
  if (mode === 'never') return false;
  if (mode === 'always') return true;
  if (mode === 'failure') return outcome === 'failed' || outcome === 'timeout';
  return outcome === 'found' || outcome === 'failed' || outcome === 'timeout';
}

const file = (dir: string): string => join(dir, 'notices.jsonl');

export function readNotices(dir: string): Notice[] {
  if (!existsSync(file(dir))) return [];
  const out: Notice[] = [];
  for (const l of readFileSync(file(dir), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l) as Notice); } catch { /* a line half written when the computer stopped */ }
  }
  return out;
}

const store = (dir: string, all: Notice[]): void => { mkdirSync(dir, { recursive: true }); writeFileSync(file(dir), `${all.slice(-KEEP).map((n) => JSON.stringify(n)).join('\n')}\n`); };

/** The latest notices, newest first, for the web page: the same lines `schedule notices` lists. */
export const recentNotices = (dir: string, n = 20): Notice[] => readNotices(dir).slice(-n).reverse();

export const unread = (dir: string): number => readNotices(dir).filter((n) => !n.read).length;
export function markRead(dir: string): number { const all = readNotices(dir); const n = all.filter((x) => !x.read).length; store(dir, all.map((x) => ({ ...x, read: true }))); return n; }

export interface NotifySeams { desktop: (title: string, text: string, platform?: NodeJS.Platform) => void }

/** The command that shows a desktop notification on each system; a failure to show one is not a failure of the job. */
export function desktopCommand(title: string, text: string, platform: NodeJS.Platform = process.platform): string[] {
  const clean = (t: string): string => t.replace(/["'`$\r\n]/g, ' ').slice(0, 200);
  if (platform === 'darwin') return ['osascript', '-e', `display notification "${clean(text)}" with title "${clean(title)}"`];
  if (platform === 'win32') return ['powershell.exe', '-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(8000, '${clean(title)}', '${clean(text)}', 'Info'); Start-Sleep -Seconds 9; $n.Dispose()`];
  return ['notify-send', clean(title), clean(text)];
}

export const realNotifySeams: NotifySeams = {
  desktop(title, text, platform) {
    const [bin, ...args] = desktopCommand(title, text, platform);
    // Detached: a balloon on Windows stays up several seconds and must not hold the schedule.
    spawnSync(bin!, args, { stdio: 'ignore', windowsHide: true, timeout: 12_000 });
  },
};

const wordFor = (r: RunRecord): string => (r.summary?.find((l) => /^Result:/.test(l))?.replace(/^Result:\s*/, '') ?? r.tail.find((l) => l.trim()) ?? r.outcome).slice(0, 240);

/** Leaves the notice this run calls for, if any. Returns it so the caller can say it was left. */
export function noteRun(dir: string, job: Job, r: RunRecord, seams: NotifySeams = realNotifySeams, platform?: NodeJS.Platform): Notice | undefined {
  if (!wants(job.notify ?? DEFAULT_NOTIFY, r.outcome)) return undefined;
  const text = `${job.id}: ${r.outcome === 'found' ? 'finished' : r.outcome}: ${wordFor(r)}`;
  const all = readNotices(dir);
  const last = [...all].reverse().find((n) => n.job === job.id);
  if (last && last.text === text && r.startedAt - last.at < REPEAT_MS) return undefined;
  const notice: Notice = { at: r.startedAt, job: job.id, outcome: r.outcome, text };
  mkdirSync(dir, { recursive: true });
  appendFileSync(file(dir), `${JSON.stringify(notice)}\n`);
  if (job.desktop) { try { seams.desktop(`OneCrew OS: ${r.outcome === 'found' ? 'job finished' : `job ${r.outcome}`}`, text, platform); } catch { /* no desktop to show it on */ } }
  return notice;
}
