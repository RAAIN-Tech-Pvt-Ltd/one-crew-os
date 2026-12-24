/**
 * The passive watch: samples what runs on this machine, and records findings with a severity, the evidence and a next
 * step. It reads only what onecrew already has (process list, project logs, listening ports it was told about) and
 * sends nothing anywhere. A finding never contains a secret: the evidence names the file and line, not the text.
 * Findings are suggestions; nothing is fixed automatically.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SECRET_PATTERNS } from './secret-patterns.ts';

export type Severity = 'low' | 'medium' | 'high';

export interface Finding {
  id: string;
  kind: 'performance' | 'security';
  severity: Severity;
  title: string;
  /** A measurement, or `file:line` for a log. Never the secret itself. */
  evidence: string;
  next: string;
  firstSeen: number;
  lastSeen: number;
  count: number;
}

export interface Sample {
  project: string;
  at: number;
  rssMb?: number;
  responseMs?: number;
  /** The supervised process id; a change between samples is a restart. */
  pid?: number | null;
  /** How late the sampler's own timer fired: a stalled event loop shows as lateness. */
  stallMs?: number;
}

export interface Listener { project: string; address: string; port: number }
export interface LogLines { project: string; file: string; lines: string[] }

export interface Limits {
  slowMs: number;
  /** Responses over `slowMs` needed among the recent samples. */
  slowCount: number;
  rssMb: number;
  restarts: number;
  stallMs: number;
}
export const DEFAULT_LIMITS: Limits = { slowMs: 1000, slowCount: 3, rssMb: 1024, restarts: 3, stallMs: 1000 };

const idOf = (...parts: string[]): string => createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 12);
const base = (f: Omit<Finding, 'id' | 'firstSeen' | 'lastSeen' | 'count'>, at: number, key: string): Finding => ({ ...f, id: idOf(f.kind, key), firstSeen: at, lastSeen: at, count: 1 });

/** Performance signals from the recent samples of every project. */
export function performance(samples: Sample[], now: number, limits: Limits = DEFAULT_LIMITS): Finding[] {
  const out: Finding[] = [];
  for (const project of [...new Set(samples.map((s) => s.project))]) {
    const mine = samples.filter((s) => s.project === project).sort((a, b) => a.at - b.at);
    const slow = mine.filter((s) => (s.responseMs ?? 0) > limits.slowMs);
    if (slow.length >= limits.slowCount) {
      const worst = Math.max(...slow.map((s) => s.responseMs!));
      out.push(base({ kind: 'performance', severity: worst > limits.slowMs * 5 ? 'high' : 'medium', title: `${project} answers slowly`, evidence: `${slow.length} of the last ${mine.length} samples took over ${limits.slowMs} ms; slowest ${worst} ms`, next: `Open ${project}'s logs around those times and profile its slowest request` }, now, `slow:${project}`));
    }
    const heavy = Math.max(0, ...mine.map((s) => s.rssMb ?? 0));
    if (heavy > limits.rssMb) out.push(base({ kind: 'performance', severity: heavy > limits.rssMb * 2 ? 'high' : 'medium', title: `${project} uses a lot of memory`, evidence: `${Math.round(heavy)} MB resident, over the ${limits.rssMb} MB limit`, next: `Check ${project} for a leak: restart it and watch whether the figure climbs again` }, now, `rss:${project}`));
    const pids = mine.map((s) => s.pid).filter((p): p is number => typeof p === 'number');
    const restarts = pids.filter((p, i) => i > 0 && p !== pids[i - 1]).length;
    if (restarts >= limits.restarts) out.push(base({ kind: 'performance', severity: 'high', title: `${project} keeps restarting`, evidence: `${restarts} restarts in the last ${mine.length} samples`, next: `Read ${project}'s log for the error before each restart` }, now, `restarts:${project}`));
  }
  const stall = Math.max(0, ...samples.map((s) => s.stallMs ?? 0));
  if (stall > limits.stallMs) out.push(base({ kind: 'performance', severity: 'medium', title: 'The engine stalled', evidence: `its timer fired ${Math.round(stall)} ms late`, next: 'Look for a long synchronous task on this machine; the machine may be overloaded' }, now, 'stall'));
  return out;
}

/** Secrets in log lines: one finding per file, with the lines (not the text) as evidence. */
export function secretsInLogs(logs: LogLines[], now: number): Finding[] {
  const out: Finding[] = [];
  for (const log of logs) {
    const hits: { line: number; what: string }[] = [];
    log.lines.forEach((text, i) => { for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) { hits.push({ line: i + 1, what }); break; } });
    if (hits.length) out.push(base({ kind: 'security', severity: 'high', title: `${log.project} wrote ${hits[0]!.what} to its log`, evidence: `${log.file}: line ${hits.map((h) => h.line).slice(0, 5).join(', ')}${hits.length > 5 ? ` and ${hits.length - 5} more` : ''}`, next: `Rotate the credential, then stop ${log.project} from printing it` }, now, `secret:${log.file}`));
  }
  return out;
}

/** A project listening on every interface is reachable from the network; a local dev server rarely means that. */
export function listeners(found: Listener[], now: number): Finding[] {
  return found
    .filter((l) => !/^(127\.|::1$|localhost$)/.test(l.address))
    .map((l) => base({ kind: 'security', severity: l.address === '0.0.0.0' || l.address === '::' ? 'medium' : 'low', title: `${l.project} listens on ${l.address}:${l.port}`, evidence: `${l.address}:${l.port}`, next: `Bind ${l.project} to 127.0.0.1 unless it is meant to be reached from other machines` }, now, `listen:${l.project}:${l.address}:${l.port}`));
}

// ---- the record ---------------------------------------------------------------------------------------------------------

export interface WatchRecord {
  paused: boolean;
  intervalSec: number;
  /** The most findings kept; the oldest by last sighting go first. */
  retention: number;
  findings: Finding[];
}
export const DEFAULT_RECORD: WatchRecord = { paused: false, intervalSec: 60, retention: 200, findings: [] };

export function load(path: string): WatchRecord {
  if (!existsSync(path)) return { ...DEFAULT_RECORD, findings: [] };
  try { return { ...DEFAULT_RECORD, ...(JSON.parse(readFileSync(path, 'utf8')) as Partial<WatchRecord>) }; } catch { throw new Error(`${path} is not valid JSON; delete it to start the watch afresh`); }
}

export function save(path: string, rec: WatchRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec, null, 2));
  renameSync(tmp, path);
}

/** Adds findings to the record. A paused watch records nothing. A repeat sighting raises the count, not a new row. */
export function record(rec: WatchRecord, found: Finding[], now: number): { rec: WatchRecord; added: number } {
  if (rec.paused) return { rec, added: 0 };
  const byId = new Map(rec.findings.map((f) => [f.id, f]));
  let added = 0;
  for (const f of found) {
    const had = byId.get(f.id);
    if (had) byId.set(f.id, { ...had, lastSeen: now, count: had.count + 1, severity: f.severity, evidence: f.evidence });
    else { byId.set(f.id, f); added++; }
  }
  const kept = [...byId.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, rec.retention);
  return { rec: { ...rec, findings: kept }, added };
}

/** One observation round: keeps a short history per project so slowness and restarts are judged over several samples. */
export class Observer {
  private history: Sample[] = [];
  private readonly keep: number;
  private readonly limits: Limits;
  constructor(keep = 20, limits: Limits = DEFAULT_LIMITS) {
    this.keep = keep;
    this.limits = limits;
  }

  /** Add this round's samples, judge them, and return what was found. */
  observe(samples: Sample[], logs: LogLines[], open: Listener[], now: number): Finding[] {
    this.history = [...this.history, ...samples].slice(-this.keep * Math.max(1, new Set(samples.map((s) => s.project)).size));
    return [...performance(this.history, now, this.limits), ...secretsInLogs(logs, now), ...listeners(open, now)];
  }
}

export const WATCH_HELP = `onecrew watch                     the findings so far, worst first
onecrew watch scan                one observation now (the engine also samples on its own interval)
onecrew watch pause | resume      stop or restart recording; a paused watch records nothing
onecrew watch interval <seconds>  how often the engine samples (at least 10)
onecrew watch clear               forget the findings
Add --json for tools. The watch reads local state only and sends nothing off this machine.`;
