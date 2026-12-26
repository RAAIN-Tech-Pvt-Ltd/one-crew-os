/**
 * `onecrew account`, `capacity`, `route`, `dispatch`, `queue` and `usage`: several agent accounts, their usage windows,
 * automatic model choice, work that continues when a limit stops it, and a usage ledger with reports.
 */
import { PROVIDER_NAMES } from '../agentpane/adapters.ts';
import { addAccount, foundSignIns, noAccountYet } from '../agentpane/connect.ts';
import { githubLogins, workTracker } from '../git/accounts.ts';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { appendApproval } from '../risk.ts';
import { ACCOUNT_AGENTS } from '../agents/providers.ts';
import { envFor, validateAccount } from '../capacity/accounts.ts';
import type { Account, Provider } from '../capacity/accounts.ts';
import { pickAccount, planWarmups } from '../capacity/planner.ts';
import { readWindow } from '../capacity/window.ts';
import { aggregate, filterRecords } from '../ledger/aggregate.ts';
import { parseClaudeTranscript, priceRecords } from '../ledger/claude-transcript.ts';
import { DIMENSIONS } from '../ledger/record.ts';
import type { Bucket, Dimension } from '../ledger/record.ts';
import { dashboardHtml, textTable } from '../ledger/report.ts';
import { LedgerStore, sync } from '../ledger/store.ts';
import type { SyncTarget } from '../ledger/store.ts';
import { selectModel } from '../routing/router.ts';
import { decideKind, isKind, kindOf, KINDS, PHASES, TASK_KINDS, TIER_ORDER } from '../routing/kinds.ts';
import { explainItem, explainRequest, renderExplained } from '../routing/explain.ts';
import { classifierOf } from './small.ts';
import { SESSION_MODES, type SessionMode } from '../agentpane/sessions.ts';
import { storeFor } from '../work/brief.ts';
import { loadOptions } from '../standards/options.ts';
import { isPolicyKey, personalPolicy, POLICY_KEYS, preferred, presetPolicy, PRESETS, savePersonalPolicy, type PolicyKey } from '../routing/policy.ts';
import { parseRoutes, ROUTE_PROVIDERS, showRoute, showRoutes } from '../routing/route.ts';
import type { Policy } from '../routing/policy.ts';
import { kpiText, kpis } from '../ledger/kpi.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import type { TaskSignals } from '../routing/router.ts';
import { buildPacket } from '../capacity/continuation.ts';
import { cloudSteps } from './cloud.ts';
import { agentSummary } from './summary.ts';
import { checkProvider } from './drift.ts';
import { capabilityRows } from './capabilities.ts';
import { startOtelReceiver } from './otel.ts';
import { capacities, gitFacts, runDue, runTask, warmupTick } from './runner.ts';
import { PROVIDER_BIN, nodeSpawner } from './providers.ts';
import { findAccounts } from './accounts.ts';
import type { FindOptions } from './accounts.ts';
import { outcomeRows, renderOutcomes, suggestions, type Run } from '../routing/outcomes.ts';
import { checkEntry, DEFAULT_FILTER, FILTERS, key as modelKey, PINNED_FREE_MODELS, type FreeFilter, type TrustedModel } from '../routing/trust.ts';
import { detectLocal, renderScreen, screenRows, shownProviders, type Local } from '../routing/screen.ts';
import { ollamaState } from '../agents/ollama.ts';
import { AgentOpsStore } from './store.ts';

export const AGENTOPS_VERBS = new Set(['account', 'capacity', 'capabilities', 'models', 'route', 'dispatch', 'queue', 'usage', 'packet']);

export interface OpsIO {
  out: (t: string) => void;
  err: (t: string) => void;
  store: AgentOpsStore;
  now: () => number;
  stdin?: () => string;
  machine?: string;
  /** Whether a command is installed, and where sign-in folders are looked for (replaced in tests). */
  has?: FindOptions['has'];
  userHome?: string;
  /** Local model names, or null when no local server answers; replaced in tests. */
  localModels?: () => Promise<Local | null>;
  /** The capability table `capabilities` reports; a test supplies a fake provider. */
  capabilityTable?: Parameters<typeof capabilityRows>[1];
  /** Replaced in tests. */
  spawnInteractive?: (cmd: string, args: string[], env: Record<string, string>) => Promise<number>;
}

const PROVIDERS: Provider[] = ['claude', 'codex', 'gemini', 'opencode', 'other'];

class Usage extends Error {}

interface Parsed {
  pos: string[];
  flags: Map<string, string>;
}

function parse(args: string[], booleans: string[] = []): Parsed {
  const pos: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (booleans.includes(name)) flags.set(name, 'true');
      else {
        const v = args[++i];
        if (v === undefined) throw new Usage(`--${name} needs a value`);
        flags.set(name, v);
      }
    } else pos.push(a);
  }
  return { pos, flags };
}

const when = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');
const mins = (ms: number): string => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m` : `${Math.round(ms / 60_000)}m`);

export async function runAgentOps(argv: string[], json: boolean, io: OpsIO): Promise<number> {
  try {
    const [verb = '', ...rest] = argv;
    switch (verb) {
      case 'account': return await account(rest, json, io);
      case 'capacity': return await capacity(rest, json, io);
      case 'capabilities': return capabilities(rest, json, io);
      case 'models': return await models(rest, json, io);
      case 'route': return route(rest, json, io);
      case 'dispatch': return await dispatch(rest, json, io);
      case 'queue': return await queue(rest, json, io);
      case 'usage': return await usage(rest, json, io);
      case 'packet': return await packet(rest, io);
      default: throw new Usage(`unknown command ${verb}`);
    }
  } catch (e) {
    if (e instanceof Usage) { io.err(e.message); return 2; }
    io.err((e as Error).message);
    return 1;
  }
}

// --- capabilities ---

/** What onecrew can do with each provider: confirmed, advisory or unsupported, with the reason. Reads no provider. */
function capabilities(args: string[], json: boolean, io: OpsIO): number {
  const [name] = args;
  if (name !== undefined && !PROVIDERS.includes(name as Provider)) throw new Usage(`usage: onecrew capabilities [${PROVIDERS.join('|')}]`);
  const rows = capabilityRows(name ? [name as Provider] : PROVIDERS.filter((p) => p !== 'other'), io.capabilityTable);
  if (json) { io.out(JSON.stringify(rows, null, 2)); return 0; }
  const w = Math.max(...rows.map((r) => r.capability.length));
  let last = '';
  for (const r of rows) {
    if (r.provider !== last) { io.out(`${r.provider}`); last = r.provider; }
    io.out(`  ${r.capability.padEnd(w)}  ${r.state.padEnd(11)}  ${r.note}${r.source ? `  [${r.source}]` : ''}`);
  }
  io.out('confirmed: a test proves it (shown in brackets). advisory: attempted, not proven; a warning is shown. unsupported: not done with this provider.');
  return 0;
}

// --- account ---

async function account(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const [sub = 'list', ...rest] = args;
  const store = io.store;
  const list = store.accounts();
  if (sub === 'list') {
    // Every account this workspace uses, by kind: coding agents, git hosting and work items.
    const git = await githubLogins();
    const work = workTracker(process.cwd());
    // A sign-in found on this computer is offered and never used by itself. Looking records nothing.
    const own = await foundSignIns({ store, ...(io.has ? { has: io.has } : {}), ...(io.userHome ? { home: io.userHome } : {}) });
    const preferredId = store.settings().defaultAccount;
    if (json) { io.out(JSON.stringify({ codingAgents: list, ...(preferredId ? { default: preferredId } : {}), signedInHere: own, git, workItems: work }, null, 2)); return 0; }
    io.out('Coding agents');
    if (!list.length) io.out('  none chosen yet. Add one: onecrew account add <name> --provider claude|codex|gemini|opencode');
    for (const a of list) io.out(`  ${a.id.padEnd(16)} ${a.provider.padEnd(7)} ${a.enabled ? 'on ' : 'off'} p${a.priority} ${where(a)}${a.plan ? `  (${a.plan})` : ''}${a.id === preferredId ? '  default' : ''}`);
    for (const p of own) io.out(`  ${PROVIDER_NAMES[p]} is signed in on this computer and not used. To use it: onecrew account add ${p} --here`);
    // The local model server needs no account and no key: it is named here so the list answers "where else can work run".
    const localModels = io.localModels ? await io.localModels() : await ollamaState();
    io.out('Local models');
    io.out(localModels ? `  ollama    running: ${localModels.models.join(', ')}   (no account, no key; onecrew agent ollama to manage)` : '  ollama    not running   (no account, no key; start it: ollama serve, or open the Ollama app)');
    io.out('Git hosting');
    for (const g of git) io.out(`  ${g.detail}`);
    io.out('Work tools');
    for (const w of work) io.out(`  ${w.detail}`);
    io.out('Add a coding agent account: onecrew account add <id> --provider claude|codex|gemini;  GitHub: gh auth login')
    if (!json) {
      const listed = new Set(store.catalog().map((m) => m.provider));
      for (const p of new Set(list.map((a) => a.provider))) {
        if (!listed.has(p)) io.out(`no model in the catalog for ${p}: automatic routing cannot pick it. Add one in models.json.`);
      }
    }
    return 0;
  }
  if (sub === 'discover') {
    const found = await findAccounts({ env: process.env, existing: list, folders: true, ...(io.has ? { has: io.has } : {}), ...(io.userHome ? { home: io.userHome } : {}) });
    if (found.length) store.saveAccounts([...list, ...found]);
    if (json) { io.out(JSON.stringify(found, null, 2)); return 0; }
    for (const a of found) io.out(`added ${a.id.padEnd(16)} ${a.provider.padEnd(7)} ${where(a)}`);
    if (!found.length) io.out('Nothing new: every sign-in found here is already listed.');
    const all = [...list, ...found];
    for (const p of ACCOUNT_AGENTS) {
      const set = p.keyEnv.filter((k) => process.env[k]);
      if (set.length && !all.some((a) => a.secretRef && set.includes(a.secretRef))) io.out(`${set[0]} is set. It is billed per use, so it is not added; to add it: onecrew account add ${p.id}-key --provider ${p.id} --key-env ${set[0]}`);
    }
    if (found.some((a) => all.some((b) => b.id !== a.id && b.provider === a.provider))) io.out(SAME_PROVIDER_NOTE);
    return 0;
  }
  if (sub === 'add') {
    const p = parse(rest, ['here']);
    const id = p.pos[0];
    if (p.flags.has('here')) {
      const added = addAccount(p.flags.get('provider') ?? id ?? '', undefined, store, true);
      io.out(`Added ${added.id}: ${added.label}. No credential was read or stored. Removing it leaves the sign-in alone.`);
      if (list.some((a) => a.provider === added.provider && a.id !== added.id)) io.out(SAME_PROVIDER_NOTE);
      return 0;
    }
    if (!id) throw new Usage('usage: onecrew account add <provider> --here, or add <id> --provider claude|codex|gemini|opencode|other [--login <folder> | --key-env NAME] [--label --priority --plan --models a,b]');
    const provider = (p.flags.get('provider') ?? 'claude') as Provider;
    if (!PROVIDERS.includes(provider)) throw new Usage(`provider must be one of ${PROVIDERS.join(', ')}`);
    const keyEnv = p.flags.get('key-env');
    if (p.flags.has('login') && keyEnv) throw new Usage('give --login <folder> or --key-env <variable name>, not both');
    // Without either, the account gets its own empty folder to sign in to.
    const login = keyEnv ? undefined : (p.flags.get('login') ?? join(store.home, 'logins', id));
    const next: Account = {
      id, provider, label: p.flags.get('label') ?? id, auth: login ? 'cli-login' : 'api-key',
      ...(login ? { configDir: resolve(login) } : { secretRef: keyEnv }),
      priority: Number(p.flags.get('priority') ?? 5), enabled: true,
      ...(p.flags.get('plan') ? { plan: p.flags.get('plan') } : {}),
      ...(p.flags.get('models') ? { models: p.flags.get('models')!.split(',').filter(Boolean) } : {}),
    };
    const problems = validateAccount(next);
    if (problems.length) throw new Usage(problems.join('\n'));
    if (list.some((a) => a.id === id)) throw new Usage(`account ${id} already exists; remove it first`);
    store.saveAccounts([...list, next]);
    io.out(keyEnv ? `Added ${id}. onecrew reads $${keyEnv} when it runs; no key was stored.` : `Added ${id}. No credential was stored. Sign in with: onecrew account login ${id}`);
    if (list.some((a) => a.provider === provider)) io.out(SAME_PROVIDER_NOTE);
    return 0;
  }
  const id = rest[0];
  if (!id) throw new Usage(`usage: onecrew account ${sub} <id>`);
  const found = list.find((a) => a.id === id);
  if (!found) throw new Usage(`no account ${id}`);
  if (sub === 'verify') {
    const reports = await Promise.all((found ? [found.provider] : []).map((p) => checkProvider(p)));
    io.out(json ? JSON.stringify(reports, null, 2) : reports.map((r) => `${r.provider}: ${r.status}${r.version ? ` (${r.version})` : ''}${r.missing.length ? `, missing ${r.missing.join(' ')}` : ''}${r.message ? `: ${r.message}` : ''}`).join('\n'));
    return reports.every((r) => r.status === 'ok') ? 0 : 1;
  }
  if (sub === 'remove') {
    store.saveAccounts(list.filter((a) => a.id !== id));
    const settings = store.settings();
    if (settings.defaultAccount === id) store.saveSettings({ ...settings, defaultAccount: undefined });
    io.out(`Removed ${id}. Its sign-in was left alone.`);
    return 0;
  }
  if (sub === 'default') { store.saveSettings({ ...store.settings(), defaultAccount: id }); io.out(`${id} is the default: the Agents tab opens on it, and ask <text> goes to it.`); return 0; }
  if (sub === 'enable' || sub === 'disable') { store.saveAccounts(list.map((a) => (a.id === id ? { ...a, enabled: sub === 'enable' } : a))); io.out(`${sub}d ${id}`); return 0; }
  if (sub === 'login') {
    const bin = PROVIDER_BIN[found.provider];
    if (!bin || found.auth === 'api-key') throw new Usage('a key account has no sign-in step; set its variable instead');
    if (found.configDir) mkdirSync(found.configDir, { recursive: true });
    const env = envFor(found, process.env);
    io.out(`Starting ${bin} for ${id}. Sign in inside it (for Claude Code type /login), then exit. onecrew sees none of the credentials.`);
    return await (io.spawnInteractive ?? interactive)(bin, found.provider === 'codex' ? ['login'] : [], env);
  }
  throw new Usage('usage: onecrew account list|discover|add|remove|default|enable|disable|login|verify');
}

const SAME_PROVIDER_NOTE = 'Note: with more than one account of a provider, onecrew moves work between them. Use only your own accounts, and check the provider\'s current terms: they may not allow switching accounts to get around a limit.';

const where = (a: Account): string => (a.auth === 'cli-default' ? "the command's own sign-in" : a.auth === 'cli-login' ? `${a.configDir}` : `key in $${a.secretRef}`);

function interactive(cmd: string, args: string[], env: Record<string, string>): Promise<number> {
  return new Promise((res) => {
    const c = spawn(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
    c.on('error', () => res(127));
    c.on('close', (code) => res(code ?? 1));
  });
}

export { interactive };

// --- capacity ---

function capacity(args: string[], json: boolean, io: OpsIO): number | Promise<number> {
  const [sub = 'show', ...rest] = args;
  const store = io.store;
  const now = io.now();
  if (sub === 'record') {
    const id = rest[0];
    if (!id) throw new Usage('usage: onecrew capacity record <account>   (reads the Claude Code status line JSON on stdin)');
    let payload: unknown = {};
    try { payload = JSON.parse(io.stdin ? io.stdin() : readFileSync(0, 'utf8')); } catch { /* an unreadable payload records nothing */ }
    const windows = store.recordCapacity(id, payload, now);
    const five = windows.find((w) => w.kind === 'session');
    io.out(five?.usedPercent !== undefined ? `5h ${Math.round(five.usedPercent)}%${five.resetsAt ? ` resets ${new Date(five.resetsAt).toTimeString().slice(0, 5)}` : ''}` : 'onecrew');
    return 0;
  }
  if (sub === 'install-statusline') {
    const p = parse(rest, ['force']);
    const id = p.pos[0];
    const acct = store.accounts().find((a) => a.id === id);
    if (!acct || acct.provider !== 'claude' || acct.auth === 'api-key') throw new Usage('usage: onecrew capacity install-statusline <claude signed-in account> [--force]');
    const file = join(acct.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(io.userHome ?? homedir(), '.claude'), 'settings.json');
    let settings: Record<string, unknown> = {};
    if (existsSync(file)) {
      try { settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { throw new Usage(`${file} is not valid JSON; fix it first`); }
    }
    const command = `onecrew capacity record ${id}`;
    const have = settings.statusLine as { command?: string } | undefined;
    if (have?.command === command) { io.out('Already installed.'); return 0; }
    if (have && !p.flags.has('force')) throw new Usage(`${file} already has a status line (${have.command ?? 'custom'}); pass --force to replace it (a backup is kept)`);
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) copyFileSync(file, `${file}.onecrew-backup`);
    writeFileSync(file, JSON.stringify({ ...settings, statusLine: { type: 'command', command } }, null, 2) + '\n', 'utf8');
    io.out(`Installed. ${id} now reports its usage windows to onecrew after each response.`);
    return 0;
  }
  if (sub === 'warmup') return warmup(rest, json, io);
  const accounts = store.accounts();
  const caps = capacities(store, accounts, new Map(), now);
  const rows = caps.map((c) => {
    const s = readWindow(c.session, now);
    const w = readWindow(c.weekly, now);
    return { account: c.account.id, provider: c.account.provider, enabled: c.account.enabled, session: s.phase, sessionUsed: s.usedPercent ?? null, sessionResetsInMs: s.msToReset, weekly: w.phase, weeklyUsed: w.usedPercent ?? null, weeklyResetsInMs: w.msToReset, source: c.session?.source ?? 'unknown' };
  });
  const next = pickAccount(caps, now, { reservePercent: store.settings().reservePercent });
  if (json) { io.out(JSON.stringify({ accounts: rows, next }, null, 2)); return 0; }
  if (!rows.length) { io.out('No accounts. Find the ones on this computer: onecrew account discover'); return 0; }
  for (const r of rows) {
    io.out(`${r.account.padEnd(16)} session ${r.session === 'unstarted' ? 'not started' : `${r.sessionUsed === null ? '?' : Math.round(r.sessionUsed)}% used, resets in ${mins(r.sessionResetsInMs)}`}  weekly ${r.weekly === 'unstarted' ? 'n/a' : `${r.weeklyUsed === null ? '?' : Math.round(r.weeklyUsed)}%`}  [${r.source}]`);
  }
  const line = agentSummary(store, now);
  if (line) io.out(line);
  io.out(next.action === 'run' ? `Next: ${next.accountId} (${next.reason})` : next.action === 'wait' ? `Every account is at its limit. Earliest reset: ${next.accountId} at ${when(next.until)}` : `Next: none (${next.reason})`);
  const w = planWarmups(accounts, { ...store.settings().warmup });
  if (w.warmups.length) io.out(`Warm-up plan: open each window at ${String(Math.floor(w.warmups[0]!.atMin / 60)).padStart(2, '0')}:${String(w.warmups[0]!.atMin % 60).padStart(2, '0')} local time on working days.`);
  return 0;
}

// --- warm-up (off by default; per-account opt-in) ---

const TERMS_FLAG = 'i-have-read-the-provider-terms';

async function warmup(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const [action = 'status', ...rest] = args;
  const store = io.store;
  const s = store.settings();
  const w = s.warmup;
  if (action === 'status') {
    const plan = planWarmups(store.accounts().filter((a) => w.accounts.includes(a.id)), { enabled: w.enabled, termsAcknowledged: w.termsAcknowledged, workStartMin: w.workStartMin, workEndMin: w.workEndMin });
    const view = { enabled: w.enabled, termsAcknowledged: w.termsAcknowledged, accounts: w.accounts, hours: `${w.workStartMin / 60}:00-${w.workEndMin / 60}:00`, plan: plan.warmups, blocked: plan.blocked ?? null };
    io.out(json ? JSON.stringify(view, null, 2) : `Warm-up is ${w.enabled && w.termsAcknowledged ? 'on' : 'off'}. Accounts: ${w.accounts.join(', ') || 'none'}.${plan.blocked ? ` (${plan.blocked})` : ''}`);
    return 0;
  }
  if (action === 'enable') {
    const p = parse(rest, [TERMS_FLAG]);
    const id = p.pos[0];
    if (!id || !store.accounts().some((a) => a.id === id)) throw new Usage(`usage: onecrew capacity warmup enable <account> --${TERMS_FLAG} [--from 9] [--to 18]`);
    if (!p.flags.has(TERMS_FLAG)) throw new Usage(`Opening a usage window with a throwaway prompt is scripted use of your plan. Read the provider's current terms, then repeat with --${TERMS_FLAG}. Prefer queued real work (onecrew queue).`);
    const next = { ...w, enabled: true, termsAcknowledged: true, acknowledgedAt: io.now(), accounts: [...new Set([...w.accounts, id])], workStartMin: p.flags.has('from') ? Number(p.flags.get('from')) * 60 : w.workStartMin, workEndMin: p.flags.has('to') ? Number(p.flags.get('to')) * 60 : w.workEndMin };
    store.saveSettings({ ...s, warmup: next });
    store.audit({ action: 'warmup-enabled', account: id }, io.now());
    io.out(`Warm-up enabled for ${id}. It starts a window at most once per five hours, only on working days between the planned start and the end of the day.`);
    return 0;
  }
  if (action === 'disable') {
    const id = rest[0];
    store.saveSettings({ ...s, warmup: { ...w, accounts: id ? w.accounts.filter((a) => a !== id) : [], enabled: id ? w.enabled : false } });
    io.out(id ? `Warm-up disabled for ${id}.` : 'Warm-up is off for every account.');
    return 0;
  }
  if (action === 'run') {
    const r = await warmupTick({ store, ledger: new LedgerStore(store.ledgerRoot(), 'warmup'), now: io.now, spawner: nodeSpawner });
    io.out(json ? JSON.stringify(r, null, 2) : `Started: ${r.started.join(', ') || 'none'}. ${Object.entries(r.skipped).map(([k, v]) => `${k}: ${v}`).join('; ')}`);
    return 0;
  }
  throw new Usage('usage: onecrew capacity warmup status|enable|disable|run');
}

// --- packet (continue anywhere: another machine, a cloud session, a person) ---

async function packet(args: string[], io: OpsIO): Promise<number> {
  const p = parse(args);
  const goal = p.pos.join(' ');
  if (!goal) throw new Usage('usage: onecrew packet "<the goal>" [--task id] [--cwd dir] [--note text] [--out file]   (prints a handoff packet from git facts; push the branch first so another machine or a cloud session sees the same files)');
  const cwd = resolve(p.flags.get('cwd') ?? process.cwd());
  const facts = await gitFacts(cwd);
  const text = buildPacket(
    { itemId: p.flags.get('task') ?? 'ad-hoc', title: p.flags.get('task') ?? 'Continuing work', goal, checks: [], notes: p.flags.has('note') ? [p.flags.get('note')!] : [], openQuestions: [], ...facts },
    { accountId: 'n/a', why: 'a person moving it to another session or computer' },
    io.now(),
  );
  if (p.flags.has('cloud')) {
    const provider = p.flags.get('cloud') as Provider;
    const c = cloudSteps(provider, facts.branch, p.flags.get('out') ?? 'handoff.md');
    io.out([`Cloud continuation for ${provider} (${c.supported}):`, ...c.steps.map((s, i) => `  ${i + 1}. ${s}`), `Note: ${c.caveat}`].join('\n'));
  }
  if (p.flags.has('out')) { const f = resolve(p.flags.get('out')!); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text + '\n', 'utf8'); io.out(`Wrote ${f}. Commit and push the branch, then start the cloud or other session with this file as its first message.`); }
  else io.out(text);
  return 0;
}

// --- models ---

const MODELS_USAGE = `usage: onecrew models [prefer <kind> <route,route,...> | preset <balanced|quality|saver> [agent ...] | reset [kind] | kinds [on|off] | mode [ask|auto|pinned] | explain "<request>"] [--shared] [--cwd dir]
  A route is agent:model:effort@account, every part optional: claude:opus:high, codex:heavy, any:light:low, @work.
  A kind is one of ${POLICY_KEYS.join(', ')}.`;

/** Which models each kind of work prefers, in what order. */
async function models(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const p = parse(args, ['shared', 'staged']);
  const [sub = 'list', ...rest] = p.pos;
  const home = io.store.home;
  const cwd = resolve(p.flags.get('cwd') ?? process.cwd());
  const root = findStandardsRoot(cwd);
  const shared = p.flags.has('shared');
  const write = (change: (policy: Policy) => Policy): void => {
    if (!shared) { savePersonalPolicy(home, change(personalPolicy(home))); return; }
    if (!root) throw new Usage('a shared setting is written to the settings file: run onecrew standards install first');
    const file = join(root, '.onecrew', 'standards.json');
    const settings = JSON.parse(readFileSync(file, 'utf8')) as { models?: Policy };
    writeFileSync(file, JSON.stringify({ ...settings, models: change(settings.models ?? {}) }, null, 2) + '\n', 'utf8');
  };
  const whose = shared ? 'the project, in .onecrew/standards.json (commit it)' : 'you';
  const keyOf = (name: string | undefined): PolicyKey => {
    if (!name || !isPolicyKey(name)) throw new Usage(`a kind of work is one of ${POLICY_KEYS.join(', ')}`);
    return name;
  };
  if (sub === 'preset') {
    const [name, ...agents] = rest;
    if (!name) { for (const [n, v] of Object.entries(PRESETS)) io.out(`${n.padEnd(9)} ${v.what}`); return 0; }
    if (!PRESETS[name]) throw new Usage(`"${name}" is not a preset: ${Object.keys(PRESETS).join(', ')}`);
    const unknown = agents.find((a) => !(ROUTE_PROVIDERS as readonly string[]).includes(a));
    if (unknown) throw new Usage(`"${unknown}" is not one of ${ROUTE_PROVIDERS.join(', ')}`);
    write(() => presetPolicy(agents.length ? agents.map((provider) => ({ provider: provider as Provider, preset: name })) : [{ preset: name }]));
    io.out(`Set ${name} for ${whose}: ${PRESETS[name].what}. ${agents.length ? `In this order: ${agents.join(', ')}.` : 'Each signed-in agent uses its own model of the size named, and the one with room goes first.'}`);
    return 0;
  }
  if (sub === 'prefer') {
    const key = keyOf(rest[0]);
    if (!rest[1]) {
      const set = preferred(key, home, cwd);
      if (json) io.out(JSON.stringify({ key, source: set?.source ?? 'automatic', routes: set?.routes.map(showRoute) ?? [] }, null, 2));
      else io.out(set ? `${key}: ${showRoutes(set.routes)}   (${set.source === 'yours' ? 'yours' : 'the project\'s'}${set.key === key ? '' : `, set for ${set.key}`})` : `${key}: automatic. Set it: onecrew models prefer ${key} <route,route,...>`);
      return 0;
    }
    let routes: string[];
    try { routes = parseRoutes(rest.slice(1).join(',')).map(showRoute); } catch (e) { throw new Usage(`${(e as Error).message}\n${MODELS_USAGE}`); }
    write((policy) => ({ ...policy, [key]: routes }));
    const plain = routes.filter((r) => /:(low|medium|high)(@|$)/.test(r) && /^(gemini|opencode)/.test(r));
    io.out(`${key}: ${routes.join(', then ')} for ${whose}.${plain.length ? ` ${plain.join(' and ')}: this agent takes no effort setting, so that part is left out when it runs.` : ''}`);
    return 0;
  }
  if (sub === 'reset') {
    write((policy) => { if (!rest[0]) return {}; const next = { ...policy }; delete next[keyOf(rest[0])]; return next; });
    io.out(`Cleared ${rest[0] ?? 'every kind'} for ${whose}; automatic routing applies.`);
    return 0;
  }
  if (sub === 'explain') {
    const item = p.flags.get('item');
    const request = rest.join(' ').trim();
    if (!item && !request && !p.flags.has('staged')) throw new Usage('usage: onecrew models explain "<request>" [--kind k] [--staged] | --item <W-n>   [--cwd dir]');
    let steps;
    if (item) {
      try { steps = explainItem(workMap(cwd).load(), item, io.store, cwd, io.now()); } catch (e) { throw new Usage((e as Error).message); }
    } else steps = explainRequest(request, io.store, cwd, io.now(), { ...saidKind(p.flags.get('kind')), ...(p.flags.has('staged') ? { staged: true } : {}) });
    io.out(json ? JSON.stringify({ steps }, null, 2) : renderExplained(steps));
    return 0;
  }
  if (sub === 'mode') {
    const settings = io.store.settings();
    if (!rest[0]) { io.out(json ? JSON.stringify({ mode: settings.sessionMode ?? 'ask' }) : `${settings.sessionMode ?? 'ask'}   (ask: a deck session asks before a task goes to another agent; auto: it goes and comes back; pinned: it never does)`); return 0; }
    if (!(SESSION_MODES as readonly string[]).includes(rest[0])) throw new Usage(`usage: onecrew models mode ${SESSION_MODES.join('|')}`);
    io.store.saveSettings({ ...settings, sessionMode: rest[0] as SessionMode });
    io.out(`Deck sessions: ${rest[0]}. One session can differ: /mode in its tab.`);
    return 0;
  }
  if (sub === 'kinds') {
    const settings = io.store.settings();
    if (rest[0] === 'on' || rest[0] === 'off') {
      io.store.saveSettings({ ...settings, askKind: rest[0] === 'on' });
      io.out(rest[0] === 'on' ? 'On: when nothing else names the kind of a request, your smallest model is asked in under 1,000 tokens, and that is counted in the usage report.' : 'Off: no model is asked for the kind of a request.');
      return 0;
    }
    if (rest.length) throw new Usage('usage: onecrew models kinds [on|off]');
    if (json) { io.out(JSON.stringify({ kinds: KINDS, askSmallModel: settings.askKind === true }, null, 2)); return 0; }
    for (const k of TASK_KINDS) io.out(`${k.padEnd(10)} ${KINDS[k].what}   (starts on a ${KINDS[k].tier} model, follows ${KINDS[k].phase})`);
    io.out(`\nThe kind is what you said, else what the work item says, else what the words of the request say. Asking a small model after that is ${settings.askKind ? 'on' : 'off'}: onecrew models kinds on|off`);
    return 0;
  }
  if (sub !== 'list') throw new Usage(MODELS_USAGE);
  const rows = screenRows(home, cwd, io.store.catalog(), shownProviders(io.store.accounts()));
  const local = io.localModels ? await io.localModels() : await detectLocal();
  if (json) { io.out(JSON.stringify({ rows, local }, null, 2)); return 0; }
  io.out(renderScreen(rows, local));
  return 0;
}

// --- route ---

/** What a person said the kind is, checked; empty when they said nothing. */
function saidKind(kind: string | undefined): { said?: string } {
  if (kind === undefined) return {};
  if (!isKind(kind)) throw new Usage(`--kind must be one of ${TASK_KINDS.join(', ')}`);
  return { said: kind };
}

/** The work map of the repository a folder is in. */
const workMap = (cwd: string) => { const std = findStandardsRoot(cwd); return storeFor(std ?? cwd, std ? loadOptions(std) : null); };

/** The labels of a work item, when the task named is one of this repository. */
function labelsOf(cwd: string, item: string | undefined): readonly string[] {
  if (!item || !/^W-\d+$/.test(item)) return [];
  try { return workMap(cwd).load().items[item]?.labels ?? []; } catch { return []; }
}

function route(args: string[], json: boolean, io: OpsIO): number {
  const p = parse(args, ['risk', 'ambiguous']);
  const { kind } = kindOf(p.pos.join(' '), saidKind(p.flags.get('kind')));
  const signals: TaskSignals = {
    kind, highRisk: p.flags.has('risk'), ambiguous: p.flags.has('ambiguous'),
    ...(p.flags.has('files') ? { fileCount: Number(p.flags.get('files')) } : {}),
    ...(p.flags.has('failed') ? { failedAttempts: Number(p.flags.get('failed')) } : {}),
    ...(p.flags.has('context') ? { contextTokens: Number(p.flags.get('context')) } : {}),
  };
  const providers = [...new Set(io.store.accounts().filter((a) => a.enabled).map((a) => a.provider))];
  const model = p.flags.get('model');
  const d = selectModel(signals, io.store.catalog(), { providers: providers.length ? providers : ['claude'] }, model ? { model, source: 'run-flag' } : undefined);
  if (json) io.out(JSON.stringify(d ?? null, null, 2));
  else if (!d) io.out('No model in the catalog fits.');
  else { io.out(`${d.provider}/${d.model}  tier ${d.tier}, effort ${d.effort}${d.overridden ? `  (override: ${d.overridden})` : ''}`); for (const r of d.reasons) io.out(`  - ${r}`); }
  return d ? 0 : 1;
}

// --- dispatch ---

async function dispatch(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const p = parse(args, ['risk', 'ambiguous', 'approve-risk']);
  const prompt = p.pos.join(' ') || (p.flags.get('prompt-file') ? readFileSync(p.flags.get('prompt-file')!, 'utf8') : '');
  if (!prompt.trim()) throw new Usage('usage: onecrew dispatch "<what to do>" [--account auto|<id>] [--provider claude|codex|gemini] [--model auto|<alias>] [--kind k] [--files n] [--risk] [--cwd dir] [--task id] [--project p] [--user u]');
  const machine = io.machine ?? hostname();
  const provider = p.flags.get('provider') as Provider | undefined;
  if (provider && !PROVIDERS.includes(provider)) throw new Usage(`--provider must be one of ${PROVIDERS.join(', ')}`);
  if (!io.store.accounts().length) throw new Usage(await noAccountYet({ store: io.store, ...(io.has ? { has: io.has } : {}), ...(io.userHome ? { home: io.userHome } : {}) }));
  const cwd = resolve(p.flags.get('cwd') ?? process.cwd());
  const ops = { store: io.store, ledger: new LedgerStore(io.store.ledgerRoot(), machine.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine'), now: io.now, log: (l: string) => io.err(l), recordApproval: (e: Parameters<typeof appendApproval>[1]) => appendApproval(join(io.store.home, 'approvals.jsonl'), e) };
  const decided = await decideKind(prompt, { ...saidKind(p.flags.get('kind')), labels: labelsOf(cwd, p.flags.get('task')) }, classifierOf(ops, cwd));
  io.err(`  kind ${decided.kind}: ${decided.why}`);
  const outcome = await runTask(
    ops,
    {
      prompt, cwd, decided, account: p.flags.get('account') ?? 'auto', provider, model: p.flags.get('model') ?? 'auto',
      signals: { highRisk: p.flags.has('risk'), ambiguous: p.flags.has('ambiguous'), ...(p.flags.has('files') ? { fileCount: Number(p.flags.get('files')) } : {}), ...(p.flags.has('failed') ? { failedAttempts: Number(p.flags.get('failed')) } : {}) },
      verify: p.flags.get('verify'), approveRisk: p.flags.has('approve-risk'),
      itemId: p.flags.get('task'), project: p.flags.get('project'), user: p.flags.get('user'),
    },
  );
  if (json) io.out(JSON.stringify(outcome, null, 2));
  else {
    for (const d of outcome.decisions) io.err(`  ${d}`);
    if (outcome.status === 'done') io.out(outcome.text);
    else if (outcome.status === 'queued') io.out(`Queued as ${outcome.jobId}; it starts at ${when(outcome.until)}. Run onecrew queue watch to keep it going.`);
    else io.err(`Stopped: ${outcome.reason}`);
  }
  return outcome.status === 'failed' || outcome.status === 'not-queued' ? 1 : 0;
}

// --- queue ---

async function queue(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const [sub = 'list', ...rest] = args;
  const store = io.store;
  const deps = () => ({ store, ledger: new LedgerStore(store.ledgerRoot(), (io.machine ?? hostname()).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine'), now: io.now, spawner: nodeSpawner, log: (l: string) => io.err(l) });
  if (sub === 'list') {
    const jobs = store.queue();
    if (json) io.out(JSON.stringify(jobs, null, 2));
    else if (!jobs.length) io.out('The queue is empty.');
    else for (const j of jobs) io.out(`${j.id}  ${j.state.padEnd(8)} ${when(j.at)}  ${j.account}  ${j.prompt.split('\n')[0]!.slice(0, 60)}${j.note ? `  [${j.note}]` : ''}`);
    return 0;
  }
  if (sub === 'add') {
    const p = parse(rest);
    const prompt = p.pos.join(' ');
    const at = p.flags.get('at');
    const afterReset = p.flags.get('on-reset');
    if (!prompt || (!at && !afterReset)) throw new Usage('usage: onecrew queue add "<prompt>" (--at <ISO time> | --on-reset <account>) [--cwd dir] [--account auto|id] [--model auto|alias]');
    let due: number;
    if (at) { due = Date.parse(at); if (!Number.isFinite(due)) throw new Usage('--at must be an ISO time such as 2026-11-28T09:00:00+05:45'); }
    else {
      const acct = store.accounts().find((a) => a.id === afterReset);
      if (!acct) throw new Usage(`no account ${afterReset}`);
      const reading = readWindow(capacities(store, [acct], new Map(), io.now())[0]?.session, io.now());
      if (reading.phase === 'unstarted') throw new Usage(`${afterReset} has no open window to wait for; use --at, or run it now with onecrew dispatch`);
      due = io.now() + reading.msToReset;
    }
    const job = { id: `job-${Math.random().toString(16).slice(2, 10)}`, at: due, trigger: (at ? 'at' : 'window-reset') as 'at' | 'window-reset', account: p.flags.get('account') ?? 'auto', prompt, cwd: resolve(p.flags.get('cwd') ?? process.cwd()), model: p.flags.get('model') ?? 'auto', state: 'waiting' as const, createdAt: io.now() };
    store.saveQueue([...store.queue(), job]);
    io.out(`Queued ${job.id} for ${when(due)}.`);
    return 0;
  }
  if (sub === 'install-hint') {
    const bin = 'onecrew queue tick';
    io.out([
      'Run the queue every minute so work starts at its time even when no terminal is open. Pick one:',
      `  Linux or macOS cron:   * * * * * ${bin} >> ~/.onecrew-queue.log 2>&1`,
      `  Windows (PowerShell):  schtasks /Create /SC MINUTE /MO 1 /TN onecrew-queue /TR "${bin}"`,
      '  Any system:            onecrew queue watch   (foreground; use a service manager to keep it running)',
      'onecrew queue tick is safe to run often: a job starts at most once.',
    ].join('\n'));
    return 0;
  }
  if (sub === 'cancel') {
    const id = rest[0];
    const q = store.queue();
    if (!id || !q.some((j) => j.id === id && j.state === 'waiting')) throw new Usage('usage: onecrew queue cancel <job id of a waiting job>');
    store.saveQueue(q.map((j) => (j.id === id ? { ...j, state: 'canceled' as const } : j)));
    io.out(`Canceled ${id}.`);
    return 0;
  }
  if (sub === 'tick') {
    const r = await runDue(deps());
    io.out(json ? JSON.stringify(r, null, 2) : r.ran.length ? `Ran ${r.ran.join(', ')}.` : 'Nothing is due.');
    return 0;
  }
  if (sub === 'watch') {
    const every = Number(parse(rest).flags.get('every') ?? 30) * 1000;
    io.err(`Watching the queue every ${every / 1000}s. Stop with Ctrl+C.`);
    for (;;) {
      const r = await runDue(deps());
      if (r.ran.length) io.out(`Ran ${r.ran.join(', ')}.`);
      await warmupTick(deps());
      await new Promise((res) => setTimeout(res, every));
    }
  }
  throw new Usage('usage: onecrew queue list|add|cancel|tick|watch|install-hint');
}

// --- usage ---

const bucketOf = (v: string | undefined): Bucket => (['hour', 'day', 'week', 'month', 'none'].includes(v ?? '') ? (v as Bucket) : 'none');

async function usage(args: string[], json: boolean, io: OpsIO): Promise<number> {
  const [sub = 'report', ...rest] = args;
  const store = io.store;
  const ledger = new LedgerStore(store.ledgerRoot(), (io.machine ?? hostname()).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine');
  if (sub === 'import') {
    const [kind, path, ...more] = rest;
    if (kind !== 'claude' || !path) throw new Usage('usage: onecrew usage import claude <transcript .jsonl file> [--account id --project p --task t --user u]');
    const p = parse(more);
    const parsed = parseClaudeTranscript(readFileSync(path, 'utf8'), { account: p.flags.get('account'), project: p.flags.get('project'), task: p.flags.get('task'), user: p.flags.get('user') });
    const records = priceRecords(parsed.records, store.prices());
    const written = await ledger.append(records);
    io.out(`Imported ${written} new records (${parsed.records.length - written} already present, ${parsed.skipped} lines skipped).`);
    return 0;
  }
  if (sub === 'otel') {
    const p = parse(rest);
    const port = Number(p.flags.get('port') ?? 4318);
    const server = await startOtelReceiver(port, (records) => ledger.append(records), { account: p.flags.get('account'), project: p.flags.get('project'), user: p.flags.get('user') });
    io.out(`Receiving Claude Code telemetry on http://127.0.0.1:${port} (this machine only). In the shell that starts Claude Code set:\n  CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=otlp OTEL_EXPORTER_OTLP_PROTOCOL=http/json OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:${port}\nStop with Ctrl+C.`);
    await new Promise<void>((done) => server.on('close', () => done()));
    return 0;
  }
  if (sub === 'outcomes') {
    const p = parse(rest);
    const days = Number(p.flags.get('days') ?? 30);
    if (!Number.isFinite(days) || days <= 0) throw new Usage('--days takes a positive number');
    const rows = outcomeRows(store.auditEntries() as Run[], store.catalog(), io.now(), days);
    const sug = suggestions(rows);
    io.out(json ? JSON.stringify({ days, rows, suggestions: sug }, null, 2) : renderOutcomes(rows, sug));
    return 0;
  }
  if (sub === 'phase-budget') {
    const [phase, ...more] = rest;
    if (!phase || !(phase in PHASES)) throw new Usage(`usage: onecrew usage phase-budget <${Object.keys(PHASES).join('|')}> [--retries N|none] [--max-tier light|standard|heavy|none]`);
    const p = parse(more);
    const s = store.settings();
    const cur = { ...(s.phaseBudgets?.[phase] ?? {}) };
    if (p.flags.has('retries')) {
      const v = p.flags.get('retries')!;
      if (v === 'none') delete cur.retryCap;
      else if (!/^\d+$/.test(v)) throw new Usage('--retries takes a whole number (0 means no retry) or none');
      else cur.retryCap = Number(v);
    }
    if (p.flags.has('max-tier')) {
      const v = p.flags.get('max-tier')!;
      if (v === 'none') delete cur.maxTier;
      else if (!(TIER_ORDER as string[]).includes(v)) throw new Usage('--max-tier takes light, standard, heavy or none');
      else cur.maxTier = v as 'light' | 'standard' | 'heavy';
    }
    if (p.flags.has('retries') || p.flags.has('max-tier')) store.saveSettings({ ...s, phaseBudgets: { ...s.phaseBudgets, [phase]: cur } });
    io.out(`${phase}: retry cap ${cur.retryCap ?? 'default (2)'}, dearest tier ${cur.maxTier ?? 'any'}. A run that reaches either stops and asks.`);
    return 0;
  }
  if (sub === 'free-models') {
    const p = parse(rest);
    const s = store.settings();
    const cur = s.freeModels ?? { filter: DEFAULT_FILTER, trusted: [] };
    const filter = p.flags.get('filter');
    const trust = p.flags.get('trust');
    const untrust = p.flags.get('untrust');
    if (filter !== undefined && !(FILTERS as readonly string[]).includes(filter)) throw new Usage(`--filter takes ${FILTERS.join(' or ')}`);
    let trusted = [...cur.trusted];
    if (trust !== undefined) {
      const [provider = '', ...model] = trust.split(':');
      const entry: TrustedModel = { provider, model: model.join(':'), hosting: p.flags.get('hosting') as TrustedModel['hosting'], source: p.flags.get('source') ?? '', reviewed: p.flags.get('reviewed') ?? new Date(io.now()).toISOString().slice(0, 10) };
      const bad = checkEntry(entry);
      if (bad) throw new Usage(`usage: onecrew usage free-models --trust <provider:model> --hosting eu|us --source <https page> [--reviewed YYYY-MM-DD]: ${bad}`);
      trusted = [...trusted.filter((e) => modelKey(e.provider, e.model) !== modelKey(entry.provider, entry.model)), entry];
    }
    if (untrust !== undefined) {
      const [provider = '', ...model] = untrust.split(':');
      const left = trusted.filter((e) => modelKey(e.provider, e.model) !== modelKey(provider, model.join(':')));
      if (left.length === trusted.length) throw new Usage(`${untrust} is not on your trusted list`);
      trusted = left;
    }
    const next = { filter: (filter as FreeFilter | undefined) ?? cur.filter, trusted };
    if (filter !== undefined || trust !== undefined || untrust !== undefined) store.saveSettings({ ...s, freeModels: next });
    if (json) { io.out(JSON.stringify({ filter: next.filter, shipped: PINNED_FREE_MODELS, yours: next.trusted }, null, 2)); return 0; }
    io.out([
      `Free-model filter: ${next.filter === 'eu-us' ? 'eu-us (only trusted models hosted in the EU or the US)' : 'all (any free model; its origin is shown, or "origin unknown")'}`,
      `Shipped trusted list: ${PINNED_FREE_MODELS.length ? PINNED_FREE_MODELS.map((e) => `${e.provider}:${e.model} (${e.hosting}, checked ${e.reviewed})`).join('; ') : 'empty; the owner adds an entry only after checking its source'}`,
      `Your trusted list: ${next.trusted.length ? next.trusted.map((e) => `${e.provider}:${e.model} (${e.hosting}, ${e.source}, checked ${e.reviewed})`).join('; ') : 'empty'}`,
    ].join('\n'));
    return 0;
  }
  if (sub === 'budget') {
    const p = parse(rest);
    const s = store.settings();
    if (!p.flags.size) { io.out(`Budgets: day ${s.budgets.dayUsd ?? 'none'}, per task ${s.budgets.taskUsd ?? 'none'}, per run ${s.budgets.runUsd ?? 'none'} (USD, reported plus estimated cost); one run ${s.budgets.runMinutes ?? 'no'} minute limit, ${s.budgets.runTokens ?? 'no'} token limit (in plus out), ${s.budgets.runAttempts ?? 'no'} attempt limit (retries and continuations count), ${s.budgets.runToolCalls ?? 'no'} tool-call limit (for sessions and agents that report their tool calls; a sub-agent's calls count); warning at ${s.budgets.warnPercent ?? 80}%. A day is a UTC day: the daily budget resets at 00:00 UTC.`); return 0; }
    const num = (k: string, keep: number | undefined): number | undefined => {
      const v = p.flags.get(k);
      if (v === undefined) return keep;
      if (v === 'none') return undefined;
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new Usage(`--${k} must be a positive number or none`);
      return n;
    };
    store.saveSettings({ ...s, budgets: { dayUsd: num('day', s.budgets.dayUsd), taskUsd: num('task', s.budgets.taskUsd), runUsd: num('run', s.budgets.runUsd), runMinutes: num('run-minutes', s.budgets.runMinutes), runTokens: num('run-tokens', s.budgets.runTokens), runAttempts: num('run-attempts', s.budgets.runAttempts), runToolCalls: num('run-tool-calls', s.budgets.runToolCalls), warnPercent: num('warn', s.budgets.warnPercent) } });
    io.out('Budgets updated. A dispatch stops before starting when one is spent, and warns as one is approached. A day is a UTC day (00:00 to 24:00 UTC).');
    return 0;
  }
  if (sub === 'storage') {
    const [action = 'list', name, kind, target] = rest;
    const s = store.settings();
    if (action === 'list') { io.out(Object.keys(s.storage).length ? Object.entries(s.storage).map(([n, t]) => `${n}  ${t.kind}  ${t.kind === 'folder' ? t.path : t.remote}`).join('\n') : 'No storage targets. Add one: onecrew usage storage add <name> folder <path> | rclone <remote:path>'); return 0; }
    if (action === 'add' && name && (kind === 'folder' || kind === 'rclone') && target) {
      const t: SyncTarget = kind === 'folder' ? { kind, path: resolve(target) } : { kind, remote: target };
      store.saveSettings({ ...s, storage: { ...s.storage, [name]: t } });
      io.out(`Added storage ${name}.`);
      return 0;
    }
    throw new Usage('usage: onecrew usage storage list | add <name> folder <path> | add <name> rclone <remote:path>   (a git repository is a folder)');
  }
  if (sub === 'sync') {
    const [direction, name] = rest;
    if (direction !== 'push' && direction !== 'pull') throw new Usage('usage: onecrew usage sync push|pull [storage name]');
    const targets = Object.entries(store.settings().storage).filter(([n]) => !name || n === name);
    if (!targets.length) throw new Usage('no matching storage target; add one with onecrew usage storage add');
    let failed = false;
    for (const [n, t] of targets) {
      const r = await sync(ledger, t, direction, async (cmd, a) => { const x = await nodeSpawner(cmd, a, { cwd: process.cwd(), env: process.env as Record<string, string>, input: '', timeoutMs: 600_000 }); return { code: x.code, stderr: x.stderr }; });
      io.out(`${n}: ${r.ok ? `ok${r.copied >= 0 ? `, ${r.copied} files` : ''}` : `failed (${r.error ?? 'unknown'})`}`);
      failed ||= !r.ok;
    }
    return failed ? 1 : 0;
  }
  if (sub === 'kpi' || sub === 'audit') {
    const p = parse(rest);
    const days = Number(p.flags.get('days') ?? 30);
    if (!Number.isFinite(days) || days <= 0) throw new Usage('--days takes a positive number');
    const entries = store.auditEntries();
    if (sub === 'audit') {
      const since = io.now() - days * 86_400_000;
      const recent = entries.filter((e) => e.at >= since);
      if (json) io.out(JSON.stringify(recent, null, 2));
      else if (!recent.length) io.out('Nothing recorded in that time.');
      else for (const e of recent.slice(-100)) io.out(`${when(e.at)}  ${Object.entries(e).filter(([k]) => k !== 'at').map(([k, v]) => `${k}=${String(v)}`).join(' ')}`);
      return 0;
    }
    const report = kpis(entries, priceRecords((await ledger.readAll()).records, store.prices()), io.now(), days);
    io.out(json ? JSON.stringify(report, null, 2) : kpiText(report));
    return 0;
  }
  if (sub !== 'report' && sub !== 'dashboard') throw new Usage('usage: onecrew usage report|kpi|audit|outcomes|phase-budget|dashboard|import|otel|budget|free-models|storage|sync');
  const p = parse(rest);
  const by = (p.flags.get('by') ?? 'model').split(',').filter(Boolean) as Dimension[];
  for (const d of by) if (!DIMENSIONS.includes(d)) throw new Usage(`--by takes: ${DIMENSIONS.join(', ')}`);
  const { records, skipped } = await ledger.readAll();
  const priced = priceRecords(records, store.prices());
  const filter: Parameters<typeof filterRecords>[1] = { ...(p.flags.has('from') ? { from: Date.parse(p.flags.get('from')!) } : {}), ...(p.flags.has('to') ? { to: Date.parse(p.flags.get('to')!) } : {}) };
  for (const d of DIMENSIONS) if (p.flags.has(`only-${d}`)) filter[d] = p.flags.get(`only-${d}`);
  const data = filterRecords(priced, filter);
  const bucket = bucketOf(p.flags.get('bucket'));
  const rows = aggregate(data, by, bucket);
  const sections = [
    { title: `Tokens by ${by.join(' / ')}`, by: [...by, ...(bucket === 'none' ? [] : [bucket])], rows, kind: 'bars' as const },
    ...DIMENSIONS.filter((d) => !by.includes(d) && ['provider', 'model', 'phase', 'account', 'task', 'project'].includes(d)).map((d) => ({ title: `Tokens by ${d}`, by: [d as string], rows: aggregate(data, [d]), kind: 'bars' as const })),
    { title: 'Tokens per day', by: ['day'], rows: aggregate(data, [], 'day'), kind: 'columns' as const },
  ];
  const html = (): string => dashboardHtml('onecrew usage', sections, io.now(), skipped ? `${skipped} unreadable line(s) were skipped.` : undefined);
  if (sub === 'dashboard') {
    const port = Number(p.flags.get('port') ?? 7433);
    const server = createServer(async (req, res) => {
      // A page of another site can point its own name at this computer; it then asks for that name.
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) { res.writeHead(421).end(); return; }
      const fresh = filterRecords(priceRecords((await ledger.readAll()).records, store.prices()), filter);
      const s2 = sections.map((s) => ({ ...s, rows: s.title === 'Tokens per day' ? aggregate(fresh, [], 'day') : aggregate(fresh, s.by.filter((b) => (DIMENSIONS as readonly string[]).includes(b)) as Dimension[], s.by.includes(bucket) && bucket !== 'none' ? bucket : 'none') }));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff' });
      res.end(dashboardHtml('onecrew usage', s2, io.now()));
    });
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Usage('--port is a number from 1 to 65535');
    await new Promise<void>((ok, fail) => {
      server.once('error', (e: NodeJS.ErrnoException) => fail(e.code === 'EADDRINUSE' ? new Usage(`port ${port} is in use, perhaps by a dashboard that is already open: http://127.0.0.1:${port}/. Take another one: onecrew usage dashboard --port ${port + 1}`) : e));
      server.listen(port, '127.0.0.1', ok);
    });
    io.out(`Dashboard on http://127.0.0.1:${port}/ (this machine only). Stop with Ctrl+C.`);
    await new Promise(() => undefined);
    return 0;
  }
  if (p.flags.has('html')) { const f = resolve(p.flags.get('html')!); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, html(), 'utf8'); io.out(`Wrote ${f}`); return 0; }
  if (json) { io.out(JSON.stringify({ by, bucket, rows, skipped }, null, 2)); return 0; }
  io.out(rows.length ? textTable(rows, [...by, ...(bucket === 'none' ? [] : [bucket])]) : p.flags.has('only-task') ? `No usage recorded for ${p.flags.get('only-task')} yet.` : 'No usage recorded yet. Run work with onecrew dispatch, or onecrew usage import claude <transcript>.');
  return 0;
}
