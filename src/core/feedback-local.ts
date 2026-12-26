/**
 * "Does this work for you?" answered on this computer. A report is stored under onecrew's data folder with the
 * environment it was made on, and nothing is sent: publishing is the person opening the printed public form
 * themselves, where they give consent. Status changes stay manual; thresholds only flag.
 */
import { jsonNamed } from './named-file.ts';
import { existsSync, readFileSync } from 'node:fs';
import { release } from 'node:os';
import { join } from 'node:path';
import { aggregate, parseReport, refusals, type Issue, type Report, type Verdict } from './feedback.ts';
import { writeJsonAtomic } from './state.ts';

export interface Environment { os: string; arch: string; version: string; channel: string; terminal: string }

export interface LocalReport {
  capability: string;
  verdict: Report['verdict'];
  message: string;
  at: number;
  env: Environment;
}

/** The names match the public form's operating system choices, so local and public reports count together. */
export function osName(platform: NodeJS.Platform, osRelease: string, osReleaseFile = ''): string {
  const major = Number(osRelease.split('.')[0]);
  if (platform === 'win32') return Number(osRelease.split('.')[2]) >= 22000 ? 'Windows 11' : 'Windows 10';
  if (platform === 'darwin') {
    // Darwin 23 is macOS 14, 24 is 15, and from 25 Apple numbers macOS one ahead of Darwin.
    if (major >= 25) return `macOS ${major + 1}`;
    return major === 24 ? 'macOS 15' : major === 23 ? 'macOS 14' : 'macOS 13 or older';
  }
  if (platform !== 'linux') return platform;
  const ids = [...osReleaseFile.matchAll(/^(?:ID|ID_LIKE)=(.*)$/gm)].join(' ').toLowerCase();
  if (/debian|ubuntu/.test(ids)) return 'Linux (Debian or Ubuntu)';
  return /fedora|rhel/.test(ids) ? 'Linux (Fedora or RHEL)' : 'Linux (other)';
}

export function environment(version: string, channel: string, env: NodeJS.ProcessEnv = process.env): Environment {
  const file = '/etc/os-release';
  return {
    os: osName(process.platform, release(), process.platform === 'linux' && existsSync(file) ? readFileSync(file, 'utf8') : ''),
    arch: process.arch,
    version,
    channel,
    terminal: env.TERM_PROGRAM || (env.WT_SESSION ? 'Windows Terminal' : env.TERM || 'unknown'),
  };
}

const storePath = (home: string): string => join(home, 'capability-feedback.json');

export function localReports(home: string): LocalReport[] {
  const path = storePath(home);
  if (!existsSync(path)) return [];
  // A damaged file is reported, never read as empty: the next report would overwrite what is there.
  const list: unknown = jsonNamed(path);
  if (!Array.isArray(list)) throw new Error(`${path} is not a list of reports`);
  return list as LocalReport[];
}

/** The public repository's form (packaging/public/capability_feedback.yml), filled in. */
function formUrl(form: string, r: LocalReport): string {
  const message = [r.message, `${r.env.arch}, installed with ${r.env.channel}, terminal ${r.env.terminal}`].filter(Boolean).join('\n\n');
  return `${form}?${new URLSearchParams({ template: 'capability_feedback.yml', capability: r.capability, result: r.verdict === 'works' ? 'Works' : 'Does not work', os: r.env.os, version: r.env.version, message })}`;
}

export interface LocalContext {
  home: string;
  /** Where the public form is; '' when this build names none. */
  form: string;
  env: () => Environment;
  now?: () => number;
  read: (path: string) => string;
}

export interface Result { lines: string[]; code: number }

const flagValue = (args: string[], name: string): string => { const i = args.indexOf(name); return i < 0 ? '' : args[i + 1] ?? ''; };

function report(args: string[], ctx: LocalContext): Result {
  const [capability = '', answer = ''] = args;
  const verdict = answer === 'works' ? 'works' : answer === 'broken' ? 'broken' : null;
  const message = flagValue(args, '--message').trim();
  if (!capability.trim() || capability.startsWith('--') || !verdict) return { lines: ['onecrew feedback report "<capability>" works|broken [--message "..."]'], code: 2 };
  const unsafe = refusals(`${capability}\n${message}`);
  if (unsafe.length) return { lines: unsafe.map((why) => `not saved: the report ${why}`), code: 1 };
  const saved: LocalReport = { capability: capability.trim(), verdict, message, at: (ctx.now ?? Date.now)(), env: ctx.env() };
  writeJsonAtomic(storePath(ctx.home), [...localReports(ctx.home), saved]);
  return {
    lines: [
      `saved on this computer: ${saved.capability} ${verdict === 'works' ? 'works' : 'does not work'} on ${saved.env.os} (onecrew ${saved.env.version}). Nothing was sent.`,
      ...(ctx.form ? ['to publish it, open this link, check the form and tick consent (it opens once the public repository is published):', formUrl(ctx.form, saved)] : []),
    ],
    code: 0,
  };
}

/** Your own latest answers count as one reporter beside the public reports in an exported issues file. */
function status(args: string[], ctx: LocalContext): Result {
  const file = args.find((a) => !a.startsWith('--'));
  const mine: Report[] = localReports(ctx.home).map((r) => ({ issue: 0, reporter: 'you (this computer)', capability: r.capability, os: r.env.os, verdict: r.verdict, version: r.env.version, at: r.at }));
  let published: Report[] = [];
  if (file) {
    const issues = JSON.parse(ctx.read(file)) as Issue[];
    if (!Array.isArray(issues)) throw new Error(`${file} is not an array of issues`);
    published = issues.filter((i) => (i.labels ?? []).some((l) => (typeof l === 'string' ? l : l.name) === 'capability-feedback'))
      .flatMap((i) => { const p = parseReport(i); return p.ok ? [p.report] : []; });
  }
  const verdicts: Verdict[] = aggregate([...mine, ...published]);
  if (args.includes('--json')) return { lines: [JSON.stringify(verdicts, null, 2)], code: 0 };
  if (!verdicts.length) return { lines: ['no capability reports yet: onecrew feedback report "<capability>" works|broken'], code: 0 };
  return { lines: verdicts.map((v) => `${v.capability} on ${v.os}: ${v.summary}${v.state === 'needs-rework' ? '  (flagged: a person decides whether it goes back to needs-rework)' : ''}`), code: 0 };
}

/** `null` for a subcommand that is not about local reports. */
export function localFeedback(args: string[], ctx: LocalContext): Result | null {
  const [sub, ...rest] = args;
  if (sub !== 'report' && sub !== 'status') return null;
  try { return sub === 'report' ? report(rest, ctx) : status(rest, ctx); } catch (e) { return { lines: [(e as Error).message], code: 1 }; }
}
