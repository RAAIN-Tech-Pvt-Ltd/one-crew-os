/** `onecrew watch`: findings, pause and resume, interval, one scan now. */
import { DEFAULT_RECORD, WATCH_HELP, load, save, type Finding } from './watch.ts';

export interface WatchIo {
  /** The record file for this workspace. */
  file: string;
  /** Asks the engine for one observation now; returns how many findings were new. Absent when there is no engine. */
  scan?: () => Promise<{ added: number; paused: boolean }>;
  out: (text: string) => void;
}

const ORDER = { high: 0, medium: 1, low: 2 } as const;
const when = (t: number): string => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

export function render(findings: Finding[]): string[] {
  return [...findings].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || b.lastSeen - a.lastSeen).flatMap((f) => [
    `${f.severity.toUpperCase().padEnd(6)} ${f.kind.padEnd(11)} ${f.title}${f.count > 1 ? ` (seen ${f.count} times)` : ''}`,
    `       evidence: ${f.evidence}`,
    `       next:     ${f.next}`,
    `       first ${when(f.firstSeen)}, last ${when(f.lastSeen)}`,
  ]);
}

export async function watchCommand(args: string[], io: WatchIo): Promise<number> {
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  const [sub = 'findings', value] = rest;
  const rec = load(io.file);
  if (sub === 'findings') {
    if (json) { io.out(JSON.stringify({ paused: rec.paused, intervalSec: rec.intervalSec, findings: rec.findings }, null, 2)); return 0; }
    io.out(`${rec.paused ? 'The watch is paused.' : `The watch samples every ${rec.intervalSec} s.`} ${rec.findings.length} finding(s).`);
    for (const l of render(rec.findings)) io.out(l);
    return 0;
  }
  if (sub === 'pause' || sub === 'resume') {
    save(io.file, { ...rec, paused: sub === 'pause' });
    io.out(sub === 'pause' ? 'Paused: nothing new is recorded until you resume.' : 'Resumed.');
    return 0;
  }
  if (sub === 'interval') {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 10) { io.out('usage: onecrew watch interval <seconds>, a whole number of at least 10'); return 2; }
    save(io.file, { ...rec, intervalSec: n });
    io.out(`Sampling every ${n} s (the engine reads this at its next round).`);
    return 0;
  }
  if (sub === 'clear') { save(io.file, { ...DEFAULT_RECORD, paused: rec.paused, intervalSec: rec.intervalSec, retention: rec.retention, findings: [] }); io.out('Findings cleared.'); return 0; }
  if (sub === 'scan') {
    if (!io.scan) { io.out('the engine is not running; start it (onecrew status) and scan again'); return 1; }
    const r = await io.scan();
    io.out(r.paused ? 'The watch is paused, so nothing was recorded.' : `Scanned: ${r.added} new finding(s). Run: onecrew watch`);
    return 0;
  }
  io.out(WATCH_HELP);
  return 2;
}
