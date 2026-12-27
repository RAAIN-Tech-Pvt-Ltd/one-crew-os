/**
 * What OneCrew OS itself tracked about every agent account: usage from its own ledger, the limits each provider last
 * reported, and the audit trail. A provider's own account screen is a different thing: `/usage` in an account asks it.
 */
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { hostname } from 'node:os';
import { AgentOpsStore } from '../agentops/store.ts';
import { readWindow } from '../capacity/window.ts';
import { priceRecords } from '../ledger/claude-transcript.ts';
import { totalTokens, type UsageRecord } from '../ledger/record.ts';
import { LedgerStore } from '../ledger/store.ts';
import type { Color } from '../../ui/ansi.ts';
import { SCHEDULE_FILE } from '../schedule/file.ts';
import { automationSummary, overview as automationOverview } from '../schedule/overview.ts';
import { PaneStore } from './sessions.ts';
import { stateOf } from './suggest.ts';

export interface OverviewRow { text: string; color: Color }
const DAY = 86_400_000;

export const ledgerOf = (store: AgentOpsStore): LedgerStore => new LedgerStore(store.ledgerRoot(), hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine');

const count = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** Tokens and cost of a set of records. A record without a cost is counted in tokens and said as such. */
export function spent(records: readonly UsageRecord[]): string {
  if (!records.length) return '-';
  const tokens = records.reduce((n, r) => n + totalTokens(r), 0);
  const priced = records.filter((r) => r.costUsd !== undefined);
  const cost = priced.reduce((n, r) => n + r.costUsd!, 0);
  return `${count(tokens)}${priced.length ? ` ${cost > 0 && cost < 0.01 ? '<$0.01' : `$${cost.toFixed(2)}`}${priced.length < records.length ? '+?' : ''}` : ''}`;
}

/** The share of each window an account has used, as its provider last said; a window that has reset since says nothing. */
export function limits(store: AgentOpsStore, account: string, now: number): { session: string; week: string } {
  const windows = store.latestWindows(account)?.windows ?? [];
  const say = (kind: 'session' | 'weekly') => {
    const r = readWindow(windows.find((w) => w.kind === kind), now);
    if (r.phase === 'unstarted' || r.usedPercent === undefined) return '?';
    const left = Math.round(r.msToReset / 60_000);
    return `${Math.round(r.usedPercent)}% ${left >= 1440 ? `${Math.floor(left / 1440)}d` : left >= 60 ? `${Math.floor(left / 60)}h` : `${left}m`}`;
  };
  return { session: say('session'), week: say('weekly') };
}

export async function recordedFor(account: string, now = Date.now(), store = new AgentOpsStore()): Promise<string> {
  const mine = (await ledgerOf(store).readAll()).records.filter((r) => r.account === account);
  const priced = priceRecords(mine, store.prices());
  const since = (days: number) => spent(priced.filter((r) => r.ts >= now - days * DAY));
  const l = limits(store, account, now);
  return `${account}, recorded by OneCrew OS: today ${since(1)} · 7 days ${since(7)} · 30 days ${since(30)} · limits: session ${l.session}, week ${l.week}`;
}

export async function overviewRows(root: string, accounts: readonly { id: string; provider: string }[], running: readonly string[], now = Date.now(), store = new AgentOpsStore(), pane = new PaneStore(root)): Promise<OverviewRow[]> {
  const read = await ledgerOf(store).readAll();
  const records = priceRecords(read.records, store.prices());
  const month = records.filter((r) => r.ts >= now - 30 * DAY);
  const within = (list: readonly UsageRecord[], days: number) => list.filter((r) => r.ts >= now - days * DAY);
  const rows: OverviewRow[] = [];
  const put = (text: string, color: Color = 'gray') => rows.push({ text, color });
  const cols = (c: string[]) => [c[0]!.padEnd(16), c[1]!.padEnd(8), c[2]!.padEnd(10), c[3]!.padEnd(10), c[4]!.padEnd(15), c[5]!.padEnd(15), c[6]!].join(' ');

  const automations = (): void => {
    try {
      for (const [i, r] of automationSummary(automationOverview(root, store.home, now)).entries()) {
        if (i === 0) put('');
        put(r.text, i === 0 ? 'cyan' : r.state === 'failed' ? 'red' : r.state === 'waiting' ? 'yellow' : r.state === 'running' ? 'green' : 'gray');
      }
    } catch (err) { put(`automations could not be read: ${(err as Error).message}`, 'red'); }
  };

  // With nothing connected and nothing used, a page of empty figures says less than how to start.
  if (!accounts.length && !month.length) {
    put('Connect a coding agent to start', 'cyan');
    put('');
    put(' Claude Code     account add claude');
    put(' OpenAI Codex    account add codex');
    put(' Gemini CLI      account add gemini');
    put(' OpenCode        account add opencode');
    put('');
    put(' Type one of these, or click + Add account above. You sign in with the agent itself, in this window.', 'darkgray');
    put(' A sign-in already on this computer can be used as it is: put --here after the command.', 'darkgray');
    put('');
    put(' Then type what you want done and press Enter. It only reads your files until you press Shift+Tab.', 'darkgray');
    // Work that runs by itself is shown whether or not an account is connected here.
    if (existsSync(join(root, SCHEDULE_FILE))) automations();
    return rows;
  }
  put('Usage and audit tracked by OneCrew OS on this computer', 'cyan');
  put(cols([' account', 'program', 'session', 'week', 'today', '7 days', '30 days']), 'darkgray');
  // An account that has usage but is no longer connected is still listed.
  const known = new Map(accounts.map((a) => [a.id, a.provider]));
  for (const r of month) if (r.account && !known.has(r.account)) known.set(r.account, r.provider);
  for (const [id, provider] of known) {
    const mine = month.filter((r) => r.account === id);
    const l = limits(store, id, now);
    put(cols([` ${id}`, provider, l.session, l.week, spent(within(mine, 1)), spent(within(mine, 7)), spent(mine)]));
  }
  if (!known.size) put(' no account is connected');
  put(cols([' all', '', '', '', spent(within(month, 1)), spent(within(month, 7)), spent(month)]), 'green');
  put(' tokens and cost; a cost is the program\'s own estimate. Limits are as the provider last reported them.', 'darkgray');

  const top = (by: 'model' | 'project') => {
    const groups = new Map<string, UsageRecord[]>();
    for (const r of month) groups.set(r[by] ?? '(none)', [...(groups.get(r[by] ?? '(none)') ?? []), r]);
    return [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, 3).map(([k, v]) => `${k} ${spent(v)}`).join('   ') || '-';
  };
  put('');
  put(`By model (30 days)    ${top('model')}`);
  put(`By project (30 days)  ${top('project')}`);
  const sessions = pane.list();
  const busy = sessions.filter((s) => running.includes(`agent:${s.id}`)).length;
  const failed = sessions.filter((s) => stateOf(pane.transcript(s.id), false).state === 'failed').length;
  put(`Sessions in ${basename(resolve(root))}      ${sessions.length}: ${busy} answering, ${failed} ended in failure`);
  const b = store.settings().budgets;
  put(`Budgets (USD)         day ${b.dayUsd ?? 'none'} · task ${b.taskUsd ?? 'none'} · run ${b.runUsd ?? 'none'}   queued ${store.queue().filter((j) => j.state === 'waiting').length}`);
  if (read.skipped) put(`${read.skipped} ledger line(s) could not be read`, 'yellow');

  automations();
  put('');
  put('Audit, latest first', 'cyan');
  const audit = store.auditEntries().slice(-8).reverse();
  if (!audit.length) put(' nothing recorded yet', 'darkgray');
  for (const e of audit) put(` ${new Date(e.at).toISOString().slice(5, 16).replace('T', ' ')}Z  ${Object.entries(e).filter(([k, v]) => k !== 'at' && v !== undefined).map(([k, v]) => `${k}=${String(v)}`).join(' ')}`);
  put('');
  put('Type: usage report · usage report --by account,model · usage audit · usage kpi · usage budget · usage dashboard', 'darkgray');
  return rows;
}
