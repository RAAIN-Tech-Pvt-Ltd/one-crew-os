/**
 * Where agent operations keep their state: accounts, per-account window readings, the queue, settings and the usage
 * ledger. Everything is a plain file under onecrew's data folder; nothing is written into a managed repository and no
 * credential is ever stored.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Account } from '../capacity/accounts.ts';
import { parseStatuslineRateLimits } from '../capacity/window.ts';
import type { WindowState } from '../capacity/window.ts';
import { dataHome } from '../paths.ts';
import { replaceFile } from '../state.ts';
import type { SyncTarget } from '../ledger/store.ts';
import type { SessionMode } from '../agentpane/sessions.ts';
import { isKind, TASK_KINDS } from '../routing/kinds.ts';
import { DEFAULT_CATALOG } from '../routing/router.ts';
import type { ModelEntry } from '../routing/router.ts';
import type { FreeFilter, TrustedModel } from '../routing/trust.ts';

export interface QueueJob {
  id: string;
  /** Epoch ms the job becomes due. */
  at: number;
  /** Why it waits: a fixed time, or the reset of an account's window. */
  trigger: 'at' | 'window-reset';
  /** `auto` lets the planner choose when the job runs. */
  account: string;
  /** Only accounts of this provider. */
  provider?: Account['provider'];
  prompt: string;
  cwd: string;
  /** `auto` lets the router choose. */
  model: string;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'canceled';
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  note?: string;
}

export interface Settings {
  warmup: { enabled: boolean; termsAcknowledged: boolean; acknowledgedAt?: number; workStartMin: number; workEndMin: number; /** Accounts the person opted in, one by one. */ accounts: string[]; /** 0 is Sunday. */ workDays: number[] };
  storage: Record<string, SyncTarget>;
  /** Hops a single run may continue across accounts before it stops for a person. */
  maxHops: number;
  /** Hard stops on reported plus estimated cost in USD (day, task, one run) and on one run's minutes; unset means no limit. `warnPercent` (default 80) is where a warning starts. Unpriced usage cannot be limited. */
  budgets: { dayUsd?: number; taskUsd?: number; runUsd?: number; runMinutes?: number; runTokens?: number; runAttempts?: number; /** The most tool calls one run may make; read from the program's own events, so only where it reports them. */ runToolCalls?: number; warnPercent?: number };
  /** Reserve kept on every account's session window (percent). */
  reservePercent: number;
  /** Optional limits per phase: how many failed checks a run may retry, and the dearest tier it may use without asking. */
  phaseBudgets?: Partial<Record<string, { retryCap?: number; maxTier?: 'light' | 'standard' | 'heavy' }>>;
  /** Which free models the fallback may use: the filter, and the models this person trusts besides the shipped list. */
  freeModels?: { filter: FreeFilter; trusted: TrustedModel[] };
  /** Whether a small model may name the kind of a request nothing else could; off unless the person turns it on. */
  askKind?: boolean;
  /** What a deck session does when a task suits another agent better: ask first (the default), hand it over, or never. */
  sessionMode?: SessionMode;
  /** The coding agent account that opens first and that `ask` goes to; the one used last when unset. */
  defaultAccount?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  warmup: { enabled: false, termsAcknowledged: false, workStartMin: 9 * 60, workEndMin: 18 * 60, accounts: [], workDays: [1, 2, 3, 4, 5] },
  storage: {},
  maxHops: 3,
  budgets: {},
  reservePercent: 95,
};

export class AgentOpsStore {
  readonly home: string;

  constructor(home: string = join(dataHome(), 'agentops')) {
    this.home = home;
  }

  private file(name: string): string {
    return join(this.home, name);
  }

  private readJson<T>(name: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(this.file(name), 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(name: string, value: unknown): void {
    const target = this.file(name);
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    replaceFile(tmp, target);
  }

  accounts(): Account[] {
    return this.readJson<Account[]>('accounts.json', []);
  }
  saveAccounts(list: Account[]): void {
    this.writeJson('accounts.json', list);
  }

  settings(): Settings {
    const s = this.readJson<Partial<Settings>>('settings.json', {});
    return { ...DEFAULT_SETTINGS, ...s, budgets: s.budgets ?? {}, phaseBudgets: s.phaseBudgets ?? {}, warmup: { ...DEFAULT_SETTINGS.warmup, ...s.warmup }, storage: s.storage ?? {} };
  }
  saveSettings(s: Settings): void {
    this.writeJson('settings.json', s);
  }

  queue(): QueueJob[] {
    return this.readJson<QueueJob[]>('queue.json', []);
  }
  saveQueue(q: QueueJob[]): void {
    this.writeJson('queue.json', q);
  }

  /** Appends one line to the audit trail of actions onecrew took on its own. */
  audit(entry: Record<string, unknown>, now: number): void {
    const file = this.file('audit.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: now, ...entry }) + '\n', 'utf8');
  }

  /** Every line the audit trail holds: `at` and whatever the action recorded — runs carry their full trace. */
  auditEntries(): { at: number; action?: string; account?: string; [key: string]: unknown }[] {
    try {
      return readFileSync(this.file('audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { at: number });
    } catch {
      return [];
    }
  }

  /** The model catalog: the shipped defaults, or models.json in this folder when the person edits it. */
  catalog(): ModelEntry[] {
    const file = this.file('models.json');
    if (!existsSync(file)) return DEFAULT_CATALOG;
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`models.json is not valid JSON: ${(e as Error).message}`); }
    if (raw === null) return DEFAULT_CATALOG; // a person left `null`: the shipped catalog, as if nothing was edited
    if (!Array.isArray(raw)) throw new Error('models.json must hold a list of model entries');
    if (raw.length === 0) throw new Error('models.json holds an empty catalog; name at least one model, or delete the file for the shipped defaults');
    const problems: string[] = [];
    for (const [i, entry] of raw.entries()) checkEntry(entry, `models.json[${i}]`, problems);
    if (problems.length) throw new Error(`models.json has wrong entries; nothing is loaded:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    return raw as ModelEntry[];
  }

  prices(): Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }> {
    return this.readJson('prices.json', {});
  }

  ledgerRoot(): string {
    return join(this.home, 'ledger');
  }

  /** Appends one status line payload for an account, and returns the windows it carried. */  recordCapacity(accountId: string, payload: unknown, now: number): WindowState[] {
    const windows = parseStatuslineRateLimits(payload);
    const file = this.file(join('capacity', `${accountId}.jsonl`));
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: now, windows }) + '\n', 'utf8');
    return windows;
  }

  /** The newest known windows for an account; a reading older than its own reset is ignored by `readWindow`. */
  latestWindows(accountId: string): { at: number; windows: WindowState[] } | undefined {
    const file = this.file(join('capacity', `${accountId}.jsonl`));
    if (!existsSync(file)) return undefined;
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const v = JSON.parse(lines[i]!) as { at: number; windows: WindowState[] };
        if (Array.isArray(v.windows) && v.windows.length) return v;
      } catch {
        continue;
      }
    }
    return undefined;
  }
}

const TIERS = new Set(['light', 'standard', 'heavy']);

/**
 * One custom catalog entry, checked against the ModelEntry shape. Everything wrong is named; the caller refuses
 * rather than silently falling back, because a person who edited a file wants to know which line stopped working.
 */
function checkEntry(entry: unknown, at: string, problems: string[]): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) { problems.push(`${at}: not an object`); return; }
  const e = entry as Record<string, unknown>;
  if (typeof e.provider !== 'string' || !e.provider.trim()) problems.push(`${at}.provider: name the provider CLI (claude, codex, gemini, ollama, ...)`);
  if (typeof e.model !== 'string' || !e.model.trim()) problems.push(`${at}.model: name the model; a model name containing a colon (such as llama3.2:3b) is allowed`);
  if (typeof e.tier !== 'string' || !TIERS.has(e.tier)) problems.push(`${at}.tier: light, standard or heavy`);
  if (typeof e.relativeCost !== 'number' || !Number.isFinite(e.relativeCost) || e.relativeCost < 0) problems.push(`${at}.relativeCost: a number, 0 or more (only the ordering matters); a local model is 0`);
  if (typeof e.contextTokens !== 'number' || !Number.isFinite(e.contextTokens) || e.contextTokens < 0) problems.push(`${at}.contextTokens: a number, 0 or more`);
  if (e.source !== undefined && typeof e.source !== 'string') problems.push(`${at}.source: a URL string, or leave it out`);
  if (e.avoid !== undefined) {
    if (!Array.isArray(e.avoid)) problems.push(`${at}.avoid: a list of task kinds, or leave it out`);
    else for (const k of e.avoid) if (!isKind(k)) problems.push(`${at}.avoid: ${JSON.stringify(k)} is not a task kind (${TASK_KINDS.join(', ')})`);
  }
  if (e.local !== undefined && typeof e.local !== 'boolean') problems.push(`${at}.local: true or false, or leave it out`);
  if (e.privacy !== undefined && e.privacy !== 'local' && e.privacy !== 'cloud') problems.push(`${at}.privacy: local or cloud, or leave it out`);
}
