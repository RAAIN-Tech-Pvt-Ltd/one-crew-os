/**
 * Cost governance. The free engine records usage in a ledger and stops a dispatch when its day or task budget is
 * spent. This module adds budgets per run (agent session), project, week, month and model, a hard stop that works
 * inside a running agent session (a Claude Code hook that blocks the next tool call), month-end forecasts and
 * spend anomalies across every project and provider in the ledger.
 *
 *   onecrew budget set <scope> <usd>       scopes: run, task, day, week, month, project:<name>, model:<name>
 *   onecrew budget unset <scope>
 *   onecrew budget status [--project p]    spend against every budget, with the month-end forecast
 *   onecrew budget report [--by project|model|provider|day] [--month YYYY-MM]   analytics and anomalies
 *   onecrew budget guard                   hook entry point: reads the hook payload on stdin, exit 2 blocks
 *   onecrew budget install-hook [--dir d]  add the guard to .claude/settings.local.json (PreToolUse)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readRecord } from '../../core/state.ts';
import { type Ctx, args, command, dataHome, err, out, repoRoot, table, UsageError, writeJson } from '../_shared/kit.ts';

interface Rec {
  id: string;
  ts: number;
  provider: string;
  model: string;
  project?: string;
  task?: string;
  session?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
  costKind: string;
}

type Price = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
type Budgets = Record<string, number>;

const SCOPE = /^(run|task|day|week|month|project:[A-Za-z0-9._-]{1,80}|model:[A-Za-z0-9._/-]{1,80})$/;

function budgetsFile(): string {
  return join(dataHome(), 'budget', 'budgets.json');
}

function prices(moduleDir: string): Record<string, Price> {
  const base = readRecord<Record<string, Price>>(join(moduleDir, 'data', 'prices.json'), {});
  const own = readRecord<Record<string, Price>>(join(dataHome(), 'agentops', 'prices.json'), {});
  return { ...base, ...own };
}

function cost(r: Rec, table: Record<string, Price>): number | null {
  if (typeof r.costUsd === 'number') return r.costUsd;
  const p = table[r.model] ?? table[`${r.provider}/${r.model}`] ?? table[r.model.replace(/-\d{8}$/, '')];
  if (!p) return null;
  return (r.inputTokens * p.input + r.outputTokens * p.output + r.cacheReadTokens * (p.cacheRead ?? p.input) + r.cacheWriteTokens * (p.cacheWrite ?? p.input)) / 1_000_000;
}

function ledgerRecords(since: number): Rec[] {
  const root = join(dataHome(), 'agentops', 'ledger', 'usage');
  const out: Rec[] = [];
  const seen = new Set<string>();
  let months: string[] = [];
  try {
    months = readdirSync(root).filter((m) => /^\d{4}-\d{2}$/.test(m));
  } catch {
    return out;
  }
  const firstMonth = new Date(since).toISOString().slice(0, 7);
  for (const m of months.filter((x) => x >= firstMonth)) {
    for (const f of readdirSync(join(root, m)).filter((x) => x.endsWith('.jsonl'))) {
      for (const line of readFileSync(join(root, m, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line) as Rec;
          if (typeof r.ts !== 'number' || r.ts < since || seen.has(r.id)) continue;
          seen.add(r.id);
          out.push(r);
        } catch {
          /* a line another tool wrote badly */
        }
      }
    }
  }
  return out;
}

/** Usage of the live session from its transcript, so a hard stop does not wait for the ledger to be imported. */
function transcriptRecords(path: string, project: string): Rec[] {
  if (!path || !existsSync(path)) return [];
  const recs: Rec[] = [];
  const seen = new Set<string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try {
      const e = JSON.parse(line) as { type?: string; timestamp?: string; sessionId?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } };
      const u = e.message?.usage;
      if (e.type !== 'assistant' || !u || typeof e.message?.model !== 'string') continue;
      const key = `${e.message.id ?? ''}:${e.requestId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      recs.push({
        id: `claude:${e.sessionId ?? ''}:${key}`, ts: Date.parse(e.timestamp ?? '') || Date.now(), provider: 'claude', model: e.message.model, project, ...(e.sessionId ? { session: e.sessionId } : {}),
        inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, cacheReadTokens: u.cache_read_input_tokens ?? 0, cacheWriteTokens: u.cache_creation_input_tokens ?? 0, costKind: 'unknown',
      });
    } catch {
      /* not JSON */
    }
  }
  return recs;
}

function startOf(kind: 'day' | 'week' | 'month', now: Date): number {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), kind === 'month' ? 1 : now.getUTCDate()));
  if (kind === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.getTime();
}

interface Check {
  scope: string;
  limit: number;
  spent: number;
  over: boolean;
  unpriced: number;
}

/** Every budget's spend. `live` adds the running session's own records (deduplicated against the ledger). */
function evaluate(budgets: Budgets, tableP: Record<string, Price>, ctx: { now: Date; project?: string; session?: string; task?: string; live?: Rec[] }): Check[] {
  const monthStart = startOf('month', ctx.now);
  const weekStart = startOf('week', ctx.now);
  const recs = ledgerRecords(Math.min(monthStart, weekStart));
  const ids = new Set(recs.map((r) => r.id));
  for (const r of ctx.live ?? []) if (!ids.has(r.id)) recs.push(r);
  const checks: Check[] = [];
  for (const [scope, limit] of Object.entries(budgets).sort()) {
    let pick: (r: Rec) => boolean;
    if (scope === 'run') {
      if (!ctx.session) continue;
      pick = (r) => r.session === ctx.session;
    } else if (scope === 'task') {
      if (!ctx.task) continue;
      pick = (r) => r.task === ctx.task;
    } else if (scope === 'day') pick = (r) => r.ts >= startOf('day', ctx.now);
    else if (scope === 'week') pick = (r) => r.ts >= weekStart;
    else if (scope === 'month') pick = (r) => r.ts >= monthStart;
    else if (scope.startsWith('project:')) pick = (r) => r.ts >= monthStart && r.project === scope.slice(8);
    else pick = (r) => r.ts >= monthStart && r.model === scope.slice(6);
    let spent = 0;
    let unpriced = 0;
    for (const r of recs.filter(pick)) {
      const c = cost(r, tableP);
      if (c === null) unpriced++;
      else spent += c;
    }
    checks.push({ scope, limit, spent, over: spent >= limit, unpriced });
  }
  return checks;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export function activate(ctx: Ctx): void {
  command(ctx, 'set', 'set a budget in USD: run, task, day, week, month, project:<name>, model:<name>', (argv) => {
    const p = args(argv);
    const [scope, amount] = p.pos;
    const n = Number(amount);
    if (!scope || !SCOPE.test(scope) || !Number.isFinite(n) || n <= 0) throw new UsageError('set <run|task|day|week|month|project:<name>|model:<name>> <usd>');
    const b = readRecord<Budgets>(budgetsFile(), {});
    b[scope] = n;
    writeJson(budgetsFile(), b);
    out(`Budget ${scope} set to ${usd(n)}. Agent sessions with the guard hook stop when it is spent.`);
    return 0;
  });

  command(ctx, 'unset', 'remove a budget', (argv) => {
    const [scope] = args(argv).pos;
    const b = readRecord<Budgets>(budgetsFile(), {});
    if (!scope || !(scope in b)) throw new UsageError('unset <scope> (see onecrew budget status)');
    delete b[scope];
    writeJson(budgetsFile(), b);
    out(`Budget ${scope} removed.`);
    return 0;
  });

  command(ctx, 'status', 'spend against every budget, with the month-end forecast', (argv) => {
    const p = args(argv, [], ['project', 'session', 'task']);
    const now = new Date();
    const project = p.str('project') ?? basename(repoRoot());
    const checks = evaluate(readRecord<Budgets>(budgetsFile(), {}), prices(ctx.dir), { now, project, ...(p.str('session') ? { session: p.str('session')! } : {}), ...(p.str('task') ? { task: p.str('task')! } : {}) });
    const monthSpent = evaluate({ month: Number.MAX_SAFE_INTEGER }, prices(ctx.dir), { now })[0]!;
    const day = now.getUTCDate();
    const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const forecast = (monthSpent.spent / day) * days;
    if (p.has('json')) {
      out(JSON.stringify({ checks, month: { spent: monthSpent.spent, forecast, unpriced: monthSpent.unpriced } }, null, 2));
      return 0;
    }
    if (!checks.length) out('No budgets set. Example: onecrew budget set month 50');
    else out(table([['budget', 'spent', 'limit', 'state'], ...checks.map((c) => [c.scope, usd(c.spent), usd(c.limit), c.over ? 'SPENT' : `${Math.round((c.spent / c.limit) * 100)}%`])]));
    out(`This month: ${usd(monthSpent.spent)} so far, about ${usd(forecast)} by month end at this pace.${monthSpent.unpriced ? ` ${monthSpent.unpriced} records have no price (add them to agentops/prices.json).` : ''}`);
    return checks.some((c) => c.over) ? 1 : 0;
  });

  command(ctx, 'report', 'spend by project, model, provider or day, with anomalies', (argv) => {
    const p = args(argv, [], ['by', 'month']);
    const by = p.str('by') ?? 'project';
    if (!['project', 'model', 'provider', 'day'].includes(by)) throw new UsageError('report [--by project|model|provider|day] [--month YYYY-MM]');
    const month = p.str('month') ?? new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw new UsageError('--month YYYY-MM');
    const start = Date.parse(`${month}-01T00:00:00Z`);
    const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1);
    const t = prices(ctx.dir);
    const recs = ledgerRecords(start).filter((r) => r.ts < end);
    const groups = new Map<string, { usd: number; tokens: number; unpriced: number }>();
    const daily = new Map<string, number>();
    for (const r of recs) {
      const key = by === 'day' ? new Date(r.ts).toISOString().slice(0, 10) : (r[by as 'project' | 'model' | 'provider'] ?? '(none)');
      const g = groups.get(key) ?? { usd: 0, tokens: 0, unpriced: 0 };
      const c = cost(r, t);
      if (c === null) g.unpriced++;
      else g.usd += c;
      g.tokens += r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
      groups.set(key, g);
      const d = new Date(r.ts).toISOString().slice(0, 10);
      daily.set(d, (daily.get(d) ?? 0) + (c ?? 0));
    }
    const values = [...daily.values()].sort((a, b) => a - b);
    const median = values.length ? values[Math.floor(values.length / 2)]! : 0;
    const anomalies = [...daily].filter(([, v]) => values.length >= 5 && median > 0 && v > 2.5 * median).map(([d, v]) => ({ day: d, usd: v, median }));
    if (p.has('json')) {
      out(JSON.stringify({ month, by, groups: Object.fromEntries(groups), anomalies }, null, 2));
      return 0;
    }
    const rows = [...groups].sort((a, b) => b[1].usd - a[1].usd);
    out(rows.length ? table([[by, 'cost', 'tokens', 'unpriced'], ...rows.map(([k, g]) => [k, usd(g.usd), g.tokens.toLocaleString('en-US'), String(g.unpriced || '')])]) : `No usage in ${month}. Feed the ledger with onecrew usage import.`);
    for (const a of anomalies) out(`anomaly: ${a.day} cost ${usd(a.usd)}, ${(a.usd / a.median).toFixed(1)}x the median day`);
    return 0;
  });

  command(ctx, 'guard', 'hook entry point: blocks the next agent step when a budget is spent (exit 2)', () => {
    let payload: { session_id?: string; transcript_path?: string; cwd?: string } = {};
    try {
      payload = JSON.parse(readFileSync(0, 'utf8') || '{}');
    } catch {
      /* no payload: check the global budgets only */
    }
    const budgets = readRecord<Budgets>(budgetsFile(), {});
    if (!Object.keys(budgets).length) return 0;
    const project = basename(repoRoot(payload.cwd ?? process.cwd()));
    const live = transcriptRecords(payload.transcript_path ?? '', project);
    const checks = evaluate(budgets, prices(ctx.dir), { now: new Date(), project, ...(payload.session_id ? { session: payload.session_id } : {}), ...(process.env.ONECREW_TASK ? { task: process.env.ONECREW_TASK } : {}), live });
    const over = checks.filter((c) => c.over);
    if (!over.length) return 0;
    err(`Budget spent: ${over.map((c) => `${c.scope} ${usd(c.spent)} of ${usd(c.limit)}`).join(', ')}. Stop here, summarize the state of the work, and ask the person before spending more (onecrew budget set ... to raise it).`);
    return 2;
  });

  command(ctx, 'install-hook', 'add the guard to this repository\'s .claude/settings.local.json', (argv) => {
    const p = args(argv, [], ['dir']);
    const root = p.str('dir') ?? repoRoot();
    const file = join(root, '.claude', 'settings.local.json');
    const s = readRecord<{ hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]> }>(file, {});
    const hooks = (s.hooks ??= {});
    const list = (hooks.PreToolUse ??= []);
    const cmd = 'onecrew budget guard';
    if (list.some((h) => h.hooks.some((x) => x.command === cmd))) {
      out(`Already installed in ${file}.`);
      return 0;
    }
    list.push({ matcher: '*', hooks: [{ type: 'command', command: cmd }] });
    writeJson(file, s);
    out(`Installed: Claude Code runs ${cmd} before each tool call in this repository (${file}).`);
    return 0;
  });
}
