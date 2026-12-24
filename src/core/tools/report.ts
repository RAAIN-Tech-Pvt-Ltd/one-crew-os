import { execFile } from 'node:child_process';
import { paint } from '../../ui/ansi.ts';

export type Level = 'pass' | 'warn' | 'fail' | 'skip' | 'info';

export interface Row {
  level: Level;
  label: string;
  detail?: string;
  /** What to do about it. */
  fix?: string;
}

export interface Report {
  title: string;
  rows: Row[];
  notes?: string[];
}

const COLOR = { pass: 'green', warn: 'yellow', fail: 'red', skip: 'darkgray', info: 'cyan' } as const;
const TAG = { pass: 'pass', warn: 'warn', fail: 'FAIL', skip: 'skip', info: 'info' } as const;

export function summarize(r: Report): Record<Level, number> {
  const c: Record<Level, number> = { pass: 0, warn: 0, fail: 0, skip: 0, info: 0 };
  for (const x of r.rows) c[x.level]++;
  return c;
}

export function renderReport(r: Report): string {
  const lines = [paint(r.title, 'cyan')];
  for (const row of r.rows) {
    lines.push(`  ${paint(TAG[row.level].padEnd(4), COLOR[row.level])}  ${row.label}${row.detail ? paint(`  ${row.detail}`, 'darkgray') : ''}`);
    if (row.fix && row.level !== 'pass' && row.level !== 'info') lines.push(`        ${paint(`fix: ${row.fix}`, 'gray')}`);
  }
  const c = summarize(r);
  lines.push(`  ${c.pass} passed, ${c.warn} warning(s), ${c.fail} failed, ${c.skip} skipped${c.skip ? ' (skipped rows did not run; they are not passes)' : ''}`);
  for (const n of r.notes ?? []) lines.push(paint(`  ${n}`, 'darkgray'));
  return lines.join('\n');
}

export const hasFailures = (r: Report): boolean => r.rows.some((x) => x.level === 'fail');

/** Runs a command with a timeout. A tool that is not installed is reported as such, never as a pass. */
export function tryRun(cmd: string, args: string[], cwd: string, timeoutMs = 60_000): Promise<{ found: boolean; code: number; out: string }> {
  return new Promise((resolve) => {
    // npm and other .cmd programs need the shell on Windows. Node wants one command line there, not a list beside it.
    const shell = process.platform === 'win32' && /\.(cmd|bat)$|^npm$|^npx$/.test(cmd);
    const quote = (a: string) => (/^[\w@%+=:,./{}-]*$/.test(a) ? a : `"${a.replace(/"/g, '')}"`);
    const [file, list] = shell ? [[cmd, ...args].map(quote).join(' '), [] as string[]] : [cmd, args];
    execFile(file, list, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, shell }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
      if (e && (e.code === 'ENOENT' || /not recognized|not found/i.test(String(stderr)))) return resolve({ found: false, code: 127, out: '' });
      resolve({ found: true, code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(stdout) + String(stderr) });
    });
  });
}
