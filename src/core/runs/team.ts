/**
 * The company's record of the work coding agents did: one line for each finished run, kept beside the company's other
 * records so a team reads one account of it, on any computer and on the company server. It is off until the company
 * turns it on (`onecrew company settings set agent-work kept`).
 *
 * A line says who, where, which agent, how long, how the checks went, what it cost and which commits were made. It
 * never holds a prompt, a tool's input or output, a file's text or an email address. Each person appends to a file of
 * their own for the month, so two people never change the same line. A Claude Code session started outside OneCrew is
 * recorded when it ends, by the `session-end` hook.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { companyHome, companyRecord } from '../company/home.ts';
import { remoteOf } from '../company/identity.ts';
import { employees } from '../company/people.ts';
import { parseClaudeTranscript } from '../ledger/claude-transcript.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { isFinal, RunStore, type RunRecord } from './store.ts';

export interface WorkLine {
  id: string;
  person: string;
  repo: string;
  /** What started it: OneCrew, or the agent's own program. */
  via: 'onecrew' | 'claude-code';
  provider: string;
  models: string[];
  kind?: string;
  item?: string;
  start: number;
  end: number;
  outcome: 'completed' | 'failed' | 'cancelled' | 'ended';
  checks: { passed: number; failed: number };
  tokens: number;
  costUsd?: number;
  /** Commits this person made in the repository while it ran. Made at the same time, not proven to be the agent's. */
  commits: string[];
}

const settingFile = (root: string): string => companyRecord(root, 'agent-work.json');
export const agentWorkKept = (root: string): boolean => readRecord<{ kept?: boolean }>(settingFile(root), {}).kept === true;
export function keepAgentWork(root: string, kept: boolean, by: string | undefined): void {
  writeJsonAtomic(settingFile(root), { version: 1, kept, ...(by ? { by } : {}), at: new Date().toISOString() });
}

const folderOf = (root: string): string => join(companyHome(root), '.onecrew', 'company', 'agent-work');
const git = (root: string, args: string[]): string => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000 }); return r.status === 0 ? r.stdout.trim() : ''; };
const plain = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** The employee whose address git commits with here, else the name git commits with. */
function personOf(root: string): { id: string; email: string } {
  const email = git(root, ['config', 'user.email']);
  const known = email ? employees(root).find((e) => e.email.toLowerCase() === email.toLowerCase()) : undefined;
  return { id: known?.id ?? (plain(git(root, ['config', 'user.name'])) || 'unknown'), email };
}

const nameOf = (root: string): string => { const r = remoteOf(root); return r ? `${r.owner}/${r.repo}` : basename(resolve(root)); };
function commitsIn(root: string, email: string, from: number, to: number): string[] {
  if (!email) return [];
  const at = (t: number): string => `@${Math.floor(t / 1000)}`;
  return git(root, ['log', '--format=%h', '--fixed-strings', `--author=<${email}>`, `--since=${at(from)}`, `--until=${at(to + 1000)}`, '-n', '50']).split('\n').filter(Boolean);
}

/** Lines of a file; one that is cut off or not a record is left out and counted. */
function linesOf(file: string): { lines: WorkLine[]; bad: number } {
  let bad = 0;
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { const v = JSON.parse(l) as WorkLine; if (typeof v.id === 'string' && typeof v.start === 'number' && Array.isArray(v.models)) return [v]; } catch { /* counted below */ }
    bad += 1;
    return [];
  });
  return { lines, bad };
}

/** Adds the lines that are new or say more than before. The last line of an id is the one that counts. */
function append(root: string, lines: WorkLine[]): number {
  const byFile = new Map<string, WorkLine[]>();
  for (const l of lines) {
    const f = join(folderOf(root), new Date(l.start).toISOString().slice(0, 7), `${l.person}.jsonl`);
    byFile.set(f, [...(byFile.get(f) ?? []), l]);
  }
  let added = 0;
  for (const [file, list] of byFile) {
    const had = new Map((existsSync(file) ? linesOf(file).lines : []).map((l) => [l.id, JSON.stringify(l)]));
    const fresh = list.filter((l) => had.get(l.id) !== JSON.stringify(l));
    if (!fresh.length) continue;
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, fresh.map((l) => `${JSON.stringify(l)}\n`).join(''));
    added += fresh.length;
  }
  return added;
}

const OUTCOME = { COMPLETED: 'completed', FAILED: 'failed', CANCELLED: 'cancelled' } as const;
function lineOf(root: string, who: { id: string; email: string }, repo: string, r: RunRecord): WorkLine {
  const end = r.endedAt ?? r.updatedAt;
  return {
    id: r.id, person: who.id, repo, via: 'onecrew', provider: r.provider, models: r.model ? [r.model] : [], ...(r.kind ? { kind: r.kind } : {}), ...(r.item ? { item: r.item } : {}),
    start: r.startedAt, end, outcome: OUTCOME[r.state as keyof typeof OUTCOME], checks: { passed: r.tests.filter((t) => t.ok).length, failed: r.tests.filter((t) => !t.ok).length },
    tokens: r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite, ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }),
    commits: commitsIn(root, who.email, r.startedAt, end),
  };
}

/** Records every finished run of this repository that is not in the company's record yet. Nothing while it is off. */
export function shareRuns(root: string, store: RunStore = new RunStore(root)): number {
  if (!agentWorkKept(root)) return 0;
  const done = store.list().filter((r) => isFinal(r.state));
  if (!done.length) return 0;
  const known = new Set(readWork(root).lines.map((l) => l.id)), who = personOf(root), repo = nameOf(root);
  return append(root, done.filter((r) => !known.has(r.id)).map((r) => lineOf(root, who, repo, r)));
}

/** Records a Claude Code session from its own transcript: times, models and tokens, and nothing that was said. */
export function shareClaudeSession(root: string, session: string, transcript: string): number {
  if (!agentWorkKept(root) || !/^[\w-]{1,80}$/.test(session) || !existsSync(transcript)) return 0;
  const used = parseClaudeTranscript(readFileSync(transcript, 'utf8')).records;
  if (!used.length) return 0;
  const who = personOf(root), times = used.map((u) => u.ts), start = times.reduce((a, b) => Math.min(a, b)), end = times.reduce((a, b) => Math.max(a, b));
  return append(root, [{
    id: `c-${session}`, person: who.id, repo: nameOf(root), via: 'claude-code', provider: 'claude', models: [...new Set(used.map((u) => u.model))].filter((m) => !m.startsWith('<')),
    start, end, outcome: 'ended', checks: { passed: 0, failed: 0 }, tokens: used.reduce((s, u) => s + u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens, 0),
    commits: commitsIn(root, who.email, start, end),
  }]);
}

/** The company's record, newest first, each run once. */
export function readWork(root: string, since = 0): { lines: WorkLine[]; bad: number } {
  const at = folderOf(root), byId = new Map<string, WorkLine>();
  let bad = 0;
  if (!existsSync(at)) return { lines: [], bad };
  for (const month of readdirSync(at).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort()) {
    if (Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) < since) continue;
    for (const f of readdirSync(join(at, month)).filter((n) => n.endsWith('.jsonl'))) {
      const r = linesOf(join(at, month, f));
      bad += r.bad;
      for (const l of r.lines) byId.set(l.id, l);
    }
  }
  return { lines: [...byId.values()].filter((l) => l.start >= since).sort((a, b) => b.start - a.start), bad };
}

export interface WorkTotal { name: string; runs: number; hours: number; commits: number; /** Runs that ran checks, and those whose checks all passed. */ checked: number; passed: number; tokens: number; costUsd: number; /** Runs whose agent told no cost. */ unpriced: number }
export interface TeamWork { kept: boolean; days: number; runs: number; people: WorkTotal[]; agents: WorkTotal[]; repositories: WorkTotal[]; latest: WorkLine[]; bad: number }

function totals(lines: WorkLine[], by: (l: WorkLine) => string): WorkTotal[] {
  const out = new Map<string, WorkTotal & { shas: Set<string> }>();
  for (const l of lines) {
    const name = by(l), t = out.get(name) ?? { name, runs: 0, hours: 0, commits: 0, checked: 0, passed: 0, tokens: 0, costUsd: 0, unpriced: 0, shas: new Set<string>() };
    t.runs += 1; t.hours += Math.max(0, l.end - l.start) / 3_600_000; t.tokens += l.tokens;
    if (l.costUsd === undefined) t.unpriced += 1; else t.costUsd += l.costUsd;
    if (l.checks.passed + l.checks.failed) { t.checked += 1; if (!l.checks.failed) t.passed += 1; }
    // Two runs at the same time may both name a commit; it is one commit.
    for (const c of l.commits) t.shas.add(`${l.repo}@${c}`);
    out.set(name, t);
  }
  // By name, never by amount: this is an account of the work, not a ranking of people.
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ shas, ...t }) => ({ ...t, hours: Math.round(t.hours * 10) / 10, commits: shas.size }));
}

export function teamWork(root: string, days = 30, now = Date.now()): TeamWork {
  const { lines, bad } = readWork(root, now - days * 86_400_000);
  return { kept: agentWorkKept(root), days, runs: lines.length, people: totals(lines, (l) => l.person), agents: totals(lines, (l) => `${l.provider}${l.models[0] ? ` ${l.models[0]}` : ''}`), repositories: totals(lines, (l) => l.repo), latest: lines.slice(0, 100), bad };
}

const costOf = (t: WorkTotal): string => (t.unpriced === t.runs ? 'cost not reported' : `$${t.costUsd.toFixed(2)}${t.unpriced ? ` (${t.unpriced} not reported)` : ''}`);
export function teamLines(w: TeamWork): string[] {
  const off = 'Agent work is not kept for the company. Turn it on: onecrew company settings set agent-work kept --as me';
  if (!w.runs) return [w.kept ? `No agent work recorded in the last ${w.days} days.` : off];
  const table = (title: string, rows: WorkTotal[]): string[] => ['', title, ...rows.map((t) => `  ${t.name.padEnd(34)} ${String(t.runs).padStart(4)} runs ${String(t.hours).padStart(6)} h ${String(t.commits).padStart(4)} commits  ${t.checked ? `${t.passed} of ${t.checked} passed their checks` : 'no checks run'}  ${costOf(t)}`)];
  return [`${w.runs} agent runs in the last ${w.days} days`, ...table('PEOPLE', w.people), ...table('AGENTS', w.agents), ...table('REPOSITORIES', w.repositories),
    ...(w.bad ? ['', `${w.bad} lines could not be read and are left out`] : []), ...(w.kept ? [] : ['', off])];
}
