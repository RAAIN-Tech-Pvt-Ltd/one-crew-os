/**
 * The Agents tab: one tab for every connected coding agent account, whatever its provider. The accounts sit across the
 * top; each account has its own sessions; the repository's context is shared by all of them. Slash commands are run
 * here when the product can do them, and typed into the account's own window when only the program can.
 */
import { RunStore } from '../runs/store.ts';
import { basename, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import type { Client } from '../daemon/client.ts';
import { onecrewEntry } from '../entry.ts';
import { sideRunLines } from '../runs/side.ts';
import { answerAsk, clearAsk, pendingAsk, type Answer } from './permit.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import type { Spawner } from '../agentops/providers.ts';
import { pickFree } from './free.ts';
import { PROVIDER_NAMES, type PaneProvider } from './adapters.ts';
import { isKind, kindOf, KINDS, TASK_KINDS, type TaskKind } from '../routing/kinds.ts';
import { modeOf } from './handover.ts';
import { capacities } from '../agentops/runner.ts';
import { choiceFor, forbiddenProviders } from '../routing/policy.ts';
import { parseRoute } from '../routing/route.ts';
import { walk } from '../routing/walk.ts';
import { askedLines, PaneStore, SESSION_MODES, type PaneSection, type PaneSession, type SessionMode } from './sessions.ts';
import { showTranscript, type Shown, type Span } from './markdown.ts';
import { fitOpencode } from './opencode.ts';
import { history, listOutside, type Outside } from './external.ts';
import { listChats, type Chat } from './history.ts';
import { slashCommands, slashList, stateOf, subAgentsOf, VENDOR_COMMANDS, type Slash } from './suggest.ts';
import { accountEnv, addAccount, SAME_TERMS_NOTE } from './connect.ts';
import { limits, recordedFor } from './overview.ts';
import { arrange } from '../../ui/tab-order.ts';
import { realSeams } from '../schedule/agent-job.ts';
import { gitSeam, runStaged, setStage, showStages } from './stages.ts';
import { usageBars } from './usage-bars.ts';
import { configuredModel } from './model.ts';
import { runInside, subcommand, type Running, type Runner } from './inside.ts';
import { chipStrip } from '../../ui/strip.ts';
import { sessionDiffLines } from './board.ts';

/** The slash commands that start with what is typed, for the account's provider; all of them when only `/` is typed. */
export function slashMatches(provider: PaneProvider, typed: string, width: number, reported: readonly string[] = []): string {
  const word = typed.split(/\s/)[0]!.toLowerCase();
  const hits = slashCommands(provider, reported).filter((c) => c.startsWith(word));
  const text = hits.length ? `${provider} commands: ${hits.join('  ')}` : `no ${provider} command starts with ${word}; type / for all of them`;
  return text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;
}

export const PANE_HELP = '/ commands · Alt+←→ accounts · Alt+↑↓ sessions';

/** The model a session runs and how hard it thinks: what the program reported, else what was chosen. */
export const modelOf = (s: Pick<PaneSession, 'model' | 'effort' | 'activeModel' | 'routed'>): string => `model ${s.activeModel ?? s.model ?? s.routed?.model ?? 'default'} · thinking ${s.effort ?? s.routed?.effort ?? 'default'}`;
export const SIDE = 34;
export const MENU_ROWS = 8;

/** The commands offered while one is being typed: nothing once its name is finished. */
export function slashMenu(provider: PaneProvider, typed: string, reported: readonly string[] = []): Slash[] {
  const valued = /^\/(model|kind|mode|thinking|permissions|usage) [\w .()-]*$/.exec(typed);
  if (valued) {
    const offered = choices(provider, valued[1]!).map(([value, about]): Slash => ({ name: `/${valued[1]} ${value}`, about, where: 'here' })).filter((c) => c.name.startsWith(typed));
    // A value typed in full is finished: Enter runs it.
    return offered.some((c) => c.name === typed) ? [] : offered;
  }
  if (!/^\/[\w:-]*$/.test(typed)) return [];
  return slashList(provider, reported).filter((c) => c.name.startsWith(typed.toLowerCase()));
}

/** The commands whose value is chosen from a list; Enter on one of them opens the list. */
export const VALUED = ['/model', '/kind', '/mode', '/thinking', '/permissions'];

/** What can be set or asked with a command, for the account's program. */
function choices(provider: PaneProvider, command: string): [string, string][] {
  if (command === 'mode') return [['ask', 'a task that suits another agent waits for your yes'], ['auto', 'it is handed over and comes back'], ['pinned', 'every task stays here']];
  if (command === 'kind') return [...TASK_KINDS.map((k): [string, string] => [k, KINDS[k].what]), ['auto', 'read from what the request asks']];
  if (command === 'model') return [...new AgentOpsStore().catalog().filter((m) => m.provider === provider).map((m): [string, string] => [m.model, `${m.tier} tier`]), ['auto', 'the one your list names for each kind of work'], ['default', 'the account\'s own default']];
  if (command === 'thinking') return provider === 'gemini' ? [] : [['low', 'quickest'], ['medium', 'balanced'], ['high', 'most careful'], ['default', 'the program\'s own']];
  if (command === 'permissions') return [['edits on', 'may change files here'], ['edits off', 'reads only'], ...['Bash', 'Read', 'Write', 'WebSearch', 'WebFetch'].map((t): [string, string] => [`allow ${t}`, `may use ${t} in this session`])];
  return [['tracked', 'what OneCrew OS recorded']];
}

/** The menu's rows, the chosen one marked and kept in view. */
export function menuRows(menu: Slash[], at: number, width: number, room = MENU_ROWS): { text: string; chosen: boolean }[] {
  const top = Math.max(0, Math.min(at - room + 1, menu.length - room));
  const where = { here: '', conversation: '', window: '  (full screen only)' };
  const rows = menu.slice(top, top + room).map((c, i) => ({ text: ` ${top + i === at ? '›' : ' '} ${(c.label ?? c.name).padEnd(18)} ${c.about}${where[c.where]}`.slice(0, width), chosen: top + i === at }));
  return [{ text: ` commands ${at + 1} of ${menu.length} · ↑↓ choose · Tab completes`.slice(0, width), chosen: false }, ...rows];
}

export const OVERVIEW = '+overview';
/** The chip that shows the repository's shared context. */
export const CONTEXT = '+context';
/** The chip that lists every conversation, with any account. */
export const HISTORY = '+history';
export interface Account { id: string; provider: string; own?: boolean; name?: string; plan?: string; signedOut?: boolean }
export type SideAction = 'hide' | 'new' | 'keep' | 'fold-sessions' | 'fold-subs' | 'fold-outside' | 'fold-elsewhere' | 'delete' | `outside:${string}`;
export interface PaneRow { left: string; spans?: Span[]; right: string; heading?: boolean; mine?: boolean; active?: boolean; session?: string; sub?: number; action?: SideAction }
export interface BoxRow { text: string; color: 'gray' | 'darkgray' | 'cyan' | 'yellow' | 'green' }

/** A line cut to the screen at a space where there is one, so words are read whole. */
export function wrapLine(line: string, width: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const at = space > width / 2 ? space : width;
    out.push(rest.slice(0, at));
    rest = rest.slice(space > width / 2 ? at + 1 : at);
  }
  out.push(rest);
  return out;
}

export interface Strip { text: string; under: string; active: { from: number; to: number }; hits: { id: string; from: number; to: number }[] }

/** One cell per program in the tabs: a terminal cannot draw their logos. The name is in the account's details. */
export const ICONS: Record<string, string> = { claude: '✻', codex: '◎', gemini: '✦', opencode: '▣' };
/** A token count in thousands or millions, as the programs write it. */
export const tokens = (n: number): string => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);

/** The chips of the accounts' row that cannot be moved: Overview, Context, History and the buttons. */
export const lockedChip = (id: string): boolean => id === OVERVIEW || id === CONTEXT || id === HISTORY || id === '+add' || id === '+sessions';

/** An account in words: its provider, then the name the person gave it, or who its own sign-in belongs to, without the address. */
export const accountName = (a: Account): string => {
  const own = a.own || a.id === a.provider;
  return `${PROVIDER_NAMES[a.provider as PaneProvider] ?? a.provider} · ${own ? a.name?.split('@')[0]?.slice(0, 20) || 'default' : a.id}`;
};

/** The account to open and to ask: the one set as default, else the one used last, else the first. */
export const preferred = (accounts: readonly Account[], chosen?: string | null, last?: string | null): Account | undefined =>
  accounts.find((a) => a.id === chosen) ?? accounts.find((a) => a.id === last) ?? accounts[0];

/** An account by its number in the list shown, its id, or its provider where only one account has it. */
export function pickAccount(typed: string, accounts: readonly Account[]): Account | undefined {
  const t = typed.trim().toLowerCase();
  if (/^\d+$/.test(t)) return accounts[Number(t) - 1];
  const same = accounts.filter((a) => a.provider === t);
  return accounts.find((a) => a.id.toLowerCase() === t && (a.id !== a.provider || same.length < 2)) ?? (same.length === 1 ? same[0] : undefined);
}

/** The accounts, numbered, for a question that has to know which. */
export const accountLines = (accounts: readonly Account[]): string[] => accounts.map((a, i) => ` ${i + 1}. ${accountName(a)}${a.signedOut ? ' (not signed in)' : ''}`);

/** The accounts as a row of tabs with a line under it, heavy below the open one; where a click on each lands (1 based). */
export function accountStrip(accounts: Account[], active: string, width: number, hidden = false, order: readonly string[] = []): Strip {
  return chipStrip(arrange([
    { id: OVERVIEW, label: 'Overview' },
    { id: CONTEXT, label: 'Context' },
    { id: HISTORY, label: 'History' },
    ...accounts.map((a) => ({ id: a.id, label: `${a.id === active ? '●' : '○'} ${accountName(a)}${a.signedOut ? ' · not signed in' : ''}` })),
    { id: '+add', label: '+ Add account' },
    ...(hidden ? [{ id: '+sessions', label: '‹ Sessions' }] : []),
  ], (t) => t.id, order, lockedChip), active, width);
}

const RINGS = ['○', '◔', '◑', '◕', '●'];
const ring = (percent: number): string => RINGS[Math.min(4, Math.max(0, Math.round(percent / 25)))]!;

/** How full the conversation is and how much of the five hour limit is used, each as a ring; empty until reported. */
export function usageOf(s: Pick<PaneSession, 'context' | 'limit'>): string {
  const parts: string[] = [];
  const { used, window } = s.context ?? {};
  if (used && window) { const p = Math.min(100, (used / window) * 100); parts.push(`${ring(p)} context ${p < 1 ? '<1' : Math.round(p)}% (${tokens(used)}/${tokens(window)})`); }
  else if (used) parts.push(`context ${tokens(used)} tokens`);
  if (s.limit !== undefined) parts.push(`${ring(s.limit)} 5h limit ${Math.round(s.limit)}%`);
  return parts.join(' · ');
}

/** The box's top edge, naming the model on the left and the usage on the right. */
function titled(left: string, right: string, width: number): string {
  const a = `─ ${left} `.slice(0, width);
  const b = right && a.length + right.length + 4 <= width ? ` ${right} ─` : '';
  return `${a}${'─'.repeat(width - a.length - b.length)}${b}`;
}

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** What is happening while a request runs: how long, and the step it is on. */
export function activity(lines: readonly string[], since: number, now: number): string {
  const from = lines.map((l) => l.startsWith('you> ')).lastIndexOf(true);
  const steps = lines.slice(from + 1).filter((l) => /^ *> /.test(l));
  const doing = steps.length ? `${steps.at(-1)!.trim().slice(2)}` : lines.slice(from + 1).some((l) => l.trim() && !l.startsWith('     ')) ? 'writing' : 'thinking';
  return `${SPIN[Math.floor(now / 120) % SPIN.length]} ${Math.max(0, Math.round((now - since) / 1000))}s · ${steps.length ? `step ${steps.length}: ` : ''}${doing}`;
}

export interface InputBox {
  /** What Enter does here, on the box's top edge: `command`, `ask <account>` or `answer`. */
  title: string;
  /** Said in the box while nothing is typed. */
  hint: string;
  /** On the right of the top edge. */
  right?: string;
  /** The line under the box. */
  below: string;
  edge?: 'cyan' | 'yellow';
  /** The line under the box is a notice, not a hint. */
  notice?: boolean;
}

/** The rows of the input: the box, then the line under it. */
export const INPUT_ROWS = 4;

/** The one input of the deck, the same on every tab: a rounded box whose title says what Enter does there. */
export function inputFrame(typed: string, width: number, o: InputBox): { rows: BoxRow[]; column: number } {
  const inner = Math.max(20, width - 4);
  const room = inner - 2;
  const shown = typed.length > room - 1 ? `…${typed.slice(-(room - 2))}` : typed;
  const edge = o.edge ?? 'cyan';
  return {
    column: 5 + shown.length,
    rows: [
      { text: `╭${titled(o.title, o.right ?? '', inner)}╮`, color: edge },
      { text: `│ > ${(shown || o.hint).slice(0, room - 1).padEnd(room - 1)}│`, color: typed ? 'gray' : 'darkgray' },
      { text: `╰${'─'.repeat(inner)}╯`, color: edge },
      { text: ` ${o.below}`.slice(0, width), color: o.notice ? 'yellow' : 'darkgray' },
    ],
  };
}

/** The input on an account's tab: what is typed there goes to that account. */
export function inputBox(typed: string, width: number, account: string, session: Pick<PaneSession, 'id' | 'provider' | 'edits' | 'model' | 'effort' | 'activeModel' | 'commands' | 'context' | 'limit'>, busy: boolean, notice?: string, detailed = false, question = false): { rows: BoxRow[]; column: number } {
  const mode = `${session.provider} ${session.id} · ${modelOf(session)} · ${session.edits ? 'may edit files' : 'read only'} · shared context${busy ? ' · answering… (stop ends it)' : ''}`;
  return inputFrame(typed, width, {
    title: question ? 'answer' : `ask ${account}${detailed ? '' : ` · ${modelOf(session)}`}`,
    // With the account's details beside the conversation, its usage is there and not on the box.
    right: detailed ? '' : usageOf(session),
    hint: question ? 'Type your answer' : `Ask ${PROVIDER_NAMES[session.provider]} anything, or type / for its commands`,
    // One row: a notice, the matching / commands while typing one, or what the session is and the keys.
    below: notice ?? (typed.startsWith('/') ? slashMatches(session.provider, typed, width - 2, session.commands) : detailed ? `${busy ? 'answering… (stop ends it)  |  ' : ''}${PANE_HELP} · @ files` : `${mode}  |  ${PANE_HELP}`),
    notice: Boolean(notice),
    edge: busy ? 'yellow' : 'cyan',
  });
}

/** Opens the program's own screen in a separate window, only when `window` is typed; the product stays where it is. */
export function openVendorWindow(provider: PaneProvider, cwd: string, initial?: string, env: NodeJS.ProcessEnv = process.env, resume?: string): void {
  const wanted = vendorArgs(provider, initial, resume);
  const extra = provider === 'opencode' ? fitOpencode(wanted) : wanted;
  const [cmd, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '""', 'cmd', '/k', provider, ...extra]]
    : process.platform === 'darwin' ? ['osascript', ['-e', `tell application "Terminal" to do script "cd ${cwd.replace(/["\\]/g, '')} && ${[provider, ...extra].join(' ').replace(/["\\]/g, '')}"`]]
      : ['x-terminal-emulator', ['-e', [provider, ...extra].join(' ')]];
  const child = spawn(cmd as string, args as string[], { cwd, env, detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

/** What a program is started with to show its own screen: on the same conversation, with the command already given. */
export function vendorArgs(provider: PaneProvider, initial?: string, resume?: string): string[] {
  if (provider === 'claude') return [...(resume ? ['--resume', resume] : []), ...(initial ? [initial] : [])];
  if (provider === 'codex') return [...(resume ? ['resume', resume] : []), ...(initial ? [initial] : [])];
  if (provider === 'opencode') return resume ? ['--standalone', '--session', resume] : ['auth', 'login', '--standalone'];
  return initial ? ['-i', initial] : [];
}

export type Opener = (p: PaneProvider, cwd: string, initial?: string, env?: NodeJS.ProcessEnv, resume?: string) => void;

export interface Connect {
  message: string;
  account?: Account;
  /** The accounts to choose from before anything is signed in: the person did not say which. */
  choose?: Account[];
}

/** `account add <provider> [name] [--here]` and `account login <name>`: the sign-in runs in the account's tab. */
export function connectCommand(line: string, accounts: readonly Account[], signIn: (account: Account) => string, store?: AgentOpsStore): Connect | null {
  const typed = line.trim().split(/\s+/);
  const here = typed.includes('--here');
  const words = typed.filter((w) => w !== '--here');
  const [verb, sub] = words;
  let [, , a, b] = words;
  if (verb !== 'account' && verb !== 'login') return null;
  // The command line's form, `account add <name> --provider claude`, means the same here. A key is the engine's to add.
  if (words.includes('--key-env')) return null;
  const flag = words.indexOf('--provider');
  if (sub === 'add' && flag >= 0) [a, b] = [words[flag + 1], flag > 2 ? words[2] : undefined];
  if (verb === 'account' && sub === 'add') {
    const added = addAccount(a ?? '', b, store, here);
    const account: Account = { id: added.id, provider: added.provider, ...(added.auth === 'cli-default' ? { own: true } : {}) };
    if (here) return { message: `${accountName(account)} is ready: it uses the sign-in already on this computer. account remove ${account.id} stops using it and leaves the sign-in alone`, account };
    return { message: `added ${added.id}; ${signIn(account)}. ${SAME_TERMS_NOTE}`, account };
  }
  if (verb === 'login' || sub === 'login') {
    const name = verb === 'login' ? sub : a;
    if (!accounts.length) return { message: 'no coding agent account yet. Add one: account add' };
    const named = name ? pickAccount(name, accounts) : accounts.length === 1 ? accounts[0] : undefined;
    if (named) return { message: `${accountName(named)}: ${signIn(named)}`, account: named };
    const some = name ? accounts.filter((x) => x.provider === name.toLowerCase()) : [...accounts];
    if (some.length > 1) return { message: 'Sign in to which account?', choose: some };
    return { message: `no account '${name}'. Yours: ${accounts.map((x) => x.id).join(', ')}. Add another: account add` };
  }
  return null;
}

/** Lines that are the deck's own commands even on an agent's tab. */
const DECK_VERBS = ['home', 'tab', 'focus', 'use', 'help', 'quit', 'exit', 'down', 'reload', 'mouse', 'clear', 'cls', 'folder', 'editor', 'terminal', 'account', 'sessions', 'ask', 'history'];

export class AgentPane {
  readonly store: PaneStore;
  /** How a staged request runs each stage; a test supplies stand-ins. */
  stagedSeams: Parameters<typeof runStaged>[4] = { agent: (...a) => realSeams.agent(...a), git: gitSeam };
  /** Reads the conversations held outside the product; none are looked for unless a screen asks for it. */
  finder?: typeof listOutside;
  private outside = new Map<string, { at: number; list: Outside[] }>();
  private looking = new Set<string>();

  /**
   * The conversations held outside the product: not the ones started here, nor deleted ones. One that was opened here
   * stays in its place in this list; opening it moves nothing.
   */
  outsideOf(account: string): Outside[] {
    const sessions = this.store.list();
    const opened = new Set(sessions.flatMap((s) => (s.adopted ? [s.adopted] : [])));
    const ours = new Set(sessions.flatMap((s) => (s.adopted ? (s.ids ?? []).filter((id) => id !== s.adopted) : [...(s.ids ?? []), ...(s.resume ? [s.resume] : [])])));
    const gone = new Set(this.store.deleted());
    return (this.outside.get(account)?.list ?? []).filter((o) => !gone.has(o.id) && (opened.has(o.id) || !ours.has(o.id)));
  }

  /** Every chat with these accounts, held here or in the programs themselves, newest first. */
  chats(accounts: readonly Account[]): Chat[] {
    for (const a of accounts) void this.lookOutside(a.id, a.provider as PaneProvider);
    return listChats(this.store, new Map(accounts.map((a) => [a.id, { provider: a.provider as PaneProvider, list: this.outsideOf(a.id) }])));
  }

  /** Opens a chat from the history on its account's tab. */
  openChat(chat: Chat): string {
    if (chat.outside) return this.adopt(chat.account, chat.provider, chat.outside);
    const session = this.store.list().find((s) => s.id === chat.session);
    if (!session) return 'that conversation was deleted';
    this.pick(session);
    return `${session.id}: ${session.title}`;
  }

  /** The sessions started here, as the sidebar lists them: blank pages and opened outside conversations are not. */
  private listed(account: string): PaneSession[] { return this.sessionsOf(account).filter((s) => !s.adopted && this.store.used(s)); }

  /** Looks again for outside conversations once the last look is half a minute old. */
  async lookOutside(account: string, provider: PaneProvider, now = Date.now()): Promise<void> {
    if (!this.finder || this.looking.has(account) || now - (this.outside.get(account)?.at ?? 0) < 30_000) return;
    this.looking.add(account);
    try { this.outside.set(account, { at: now, list: await this.finder(provider, this.store.root, accountEnv(account)) }); }
    catch { this.outside.set(account, { at: now, list: [] }); }
    finally { this.looking.delete(account); }
  }

  /** Carries an outside conversation on here, with what was last said in it. */
  adopt(account: string, provider: PaneProvider, id: string): string {
    const one = this.outsideOf(account).find((o) => o.id === id);
    if (!one) return 'that conversation is no longer listed';
    const already = this.sessionsOf(account).find((s) => s.adopted === one.id);
    if (already) { this.pick(already); return `${already.id}: ${already.title}`; }
    // A program continues a conversation only in its own project, and this workspace is not it.
    if (one.elsewhere) return `that conversation belongs to ${one.dir ?? 'another project'}; open OneCrew OS there to continue it`;
    const s = this.store.create(provider, account);
    this.store.save({ ...s, title: one.title, resume: one.id, adopted: one.id, ...(one.dir && resolve(one.dir) !== this.store.root ? { dir: one.dir } : {}) });
    const before = history(provider, one);
    this.store.say(s.id, [...before, `-- continued from ${provider} outside OneCrew OS${before.length ? '' : '; its earlier messages stay with the program'}`]);
    this.pick(this.store.list().find((x) => x.id === s.id)!);
    return `${s.id} continues: ${one.title}`;
  }

  /** The session whose deletion was asked for and waits to be confirmed. */
  private doomed?: string;

  /** Deletes a session on the second ask, so one stray click or line does not lose a conversation. */
  async remove(id: string, account: string, client: Pick<Client, 'call'>): Promise<string> {
    const wanted = this.sessionsOf(account).find((s) => s.id === id || s.id === `s${id}`);
    if (!wanted) return `no session ${id} in ${account}`;
    const status = await client.call<{ entries: { name: string; state: string }[] }>('status');
    if (this.live.has(wanted.id) || this.starting.has(wanted.id) || status.entries.some((e) => e.name === `agent:${wanted.id}` && e.state === 'running')) return `${wanted.id} is still answering; stop it first`;
    if (this.doomed !== wanted.id) { this.doomed = wanted.id; return `delete ${wanted.id} "${wanted.title}"? Ask again to confirm: click "yes, delete", or type session delete ${wanted.id}`; }
    this.doomed = undefined;
    this.store.remove(wanted.id);
    this.chosen.delete(account);
    this.sub = 0;
    return `deleted ${wanted.id}; ${wanted.resume ? 'it is no longer listed here (the program keeps its own record of the conversation)' : 'nothing else was removed'}`;
  }

  /** Takes back a delete that was asked for. */
  keepSession(): string { this.doomed = undefined; return 'kept'; }

  /** A blank session to type into: the one already open for the account if there is one, so blanks do not pile up. */
  fresh(account: string, provider: PaneProvider): PaneSession {
    const s = this.sessionsOf(account).find((x) => !this.store.used(x)) ?? this.store.create(provider, account);
    this.choose(s);
    return s;
  }

  /** Puts a command and what it answered into the open conversation, so reading it never leaves the tab. */
  record(account: string, provider: PaneProvider, line: string, answer: readonly string[], open = true): void {
    const s = this.current(account, provider);
    this.choose(s);
    this.store.say(s.id, [...(open ? [...askedLines(line)] : []), '```text', ...answer, '```', '-- done']);
  }

  /** Sessions whose request is being handed to the service, before it is seen running. */
  private starting = new Set<string>();
  /** Whether a session is answering, so its screen is drawn as it goes. */
  busy(id: string, running: readonly string[]): boolean { return this.starting.has(id) || this.live.has(id) || running.includes(`agent:${id}`); }
  /** The vendor subcommand running behind each session, such as a sign-in waiting for an answer. */
  private live = new Map<string, Running>();
  /** What each of those is, and since when, so the conversation can say it is being waited for. */
  private waited = new Map<string, { what: string; since: number }>();
  private chosen = new Map<string, string>();
  /** The sub-agent of the open session shown on its own, by its number; zero shows the whole conversation. */
  private sub = 0;
  /** Whether the sessions column is shown beside the conversation. Kept per workspace, so the deck opens as it was left. */
  private open = true;
  get sessionsOpen(): boolean { return this.open; }
  setSessions(open: boolean): void { this.open = open; this.keepLayout(); }
  /** The account used last here, kept so the Agents tab opens on it. */
  private last?: string;
  get lastAccount(): string | undefined { return this.last; }
  useAccount(id: string): void { if (this.last !== id) { this.last = id; this.keepLayout(); } }
  /** The sections of the sidebar that are folded, kept the same way. */
  private folded = new Set<PaneSection>(['elsewhere']);
  fold(section: PaneSection): void { if (!this.folded.delete(section)) this.folded.add(section); this.keepLayout(); }
  /** A layout that cannot be written is still used for this run; it is only not remembered. */
  private keepLayout(): void { try { this.store.saveLayout({ open: this.open, folded: [...this.folded], ...(this.last ? { account: this.last } : {}) }); } catch { /* not remembered */ } }

  /** The commands the program reported for an account, from its latest session that heard them. */
  reported(account: string): string[] { return [...this.sessionsOf(account)].reverse().find((s) => s.commands?.length)?.commands ?? []; }
  constructor(root: string, store: PaneStore = new PaneStore(root)) {
    this.store = store;
    const kept = store.layout();
    if (kept) { this.open = kept.open; this.folded = new Set(kept.folded); this.last = kept.account; }
  }

  /**
   * Carries on any session of the repository in this account, whatever provider or account it ran on and whether it
   * finished: a new session that is given that conversation, and the shared context, with its first request.
   */
  carryOn(which: string, account: string, provider: PaneProvider): string {
    const from = this.store.list().find((s) => s.id === which || s.id === `s${which}`);
    if (!from) return `no session ${which}: the Context tab lists every session`;
    if (from.account === account) { this.choose(from); return `${from.id} is a session of ${account}; opened it`; }
    const made = this.store.create(provider, account);
    const s: PaneSession = { ...made, title: `${from.title} (from ${from.id})`.slice(0, 48), from: from.id, edits: from.edits };
    this.store.save(s);
    this.store.say(s.id, [`carries on ${from.id} (${from.provider} · ${from.account}): a summary of it, what changed, its checks and the shared context go with your first request`]);
    this.choose(s);
    return `${s.id} carries on ${from.id}; type what to do next`;
  }

  /** Where `continue free` reads accounts and the trust filter, and how it lists models; set apart in tests. */
  ops?: AgentOpsStore;
  spawner?: Spawner;

  /**
   * `continue free`: carries a session on to the first free OpenCode model the trust filter allows, with the request it
   * stopped on, its conversation and its edit setting. Offered when a session stops at its account's limit (#82).
   */
  async carryFree(from: PaneSession, client: Pick<Client, 'call' | 'root'>): Promise<string> {
    if (from.provider === 'opencode') return `${from.id} already runs on OpenCode`;
    const request = this.lastAsked(from.id);
    if (!request) return `${from.id} has no request to carry on: continue free carries on a session that stopped at its limit`;
    const found = await pickFree(this.ops ?? new AgentOpsStore(), this.store.root, this.spawner);
    if ('problem' in found) return found.problem;
    const { account, model, origin } = found.choice;
    const made = this.store.create('opencode', account.id);
    const s: PaneSession = { ...made, title: `${from.title} (from ${from.id})`.slice(0, 48), from: from.id, edits: from.edits, model };
    this.store.save(s);
    this.store.say(s.id, [
      `carries on ${from.id} (${from.provider} · ${from.account}) on the free model ${model} (${origin}), with the request it stopped on`,
      ...(from.edits ? ['  it may edit files, and OpenCode does not ask before each tool'] : []),
    ]);
    this.choose(s);
    await this.send(request, s, client);
    return `${s.id} carries on ${from.id} on ${model} with account ${account.id}`;
  }

  sessionsOf(account: string): PaneSession[] { return this.store.list().filter((s) => s.account === account); }

  /** The session shown for an account: the one chosen, else its latest started here, else a blank one. */
  current(account: string, provider: PaneProvider): PaneSession {
    const mine = this.sessionsOf(account);
    return mine.find((s) => s.id === this.chosen.get(account)) ?? this.listed(account).at(-1) ?? mine.find((s) => !this.store.used(s)) ?? this.store.create(provider, account);
  }

  choose(session: PaneSession): void { this.sub = 0; if (this.doomed !== session.id) this.doomed = undefined; this.chosen.set(session.account, session.id); }

  pick(session: PaneSession, sub = 0): void { this.choose(session); this.sub = sub; }

  /** Moves through the sidebar: the sessions, and under the open one each of its sub-agents. */
  step(account: string, provider: PaneProvider, by: number): PaneSession {
    const open = this.current(account, provider);
    const places = [...this.listed(account), ...(this.listed(account).some((s) => s.id === open.id) ? [] : [open])].flatMap((s) => [{ s, sub: 0 }, ...(s.id === open.id ? this.subAgents(s.id).map((_, i) => ({ s, sub: i + 1 })) : [])]);
    const at = places.findIndex((p) => p.s.id === open.id && p.sub === this.sub);
    const next = places[(at + by + places.length) % places.length]!;
    this.pick(next.s, by === 0 ? 0 : next.sub);
    return next.s;
  }

  /** Whether any session has asked for something and is waiting for the person. */
  waiting(): boolean {
    return this.waitingFor().length > 0;
  }

  /** Each session waiting for an answer, with the tool it asks for. */
  waitingFor(): { session: PaneSession; tool: string }[] {
    return this.store.list().flatMap((s) => { const tool = pendingAsk(this.store, s.id); return tool ? [{ session: s, tool }] : []; });
  }

  /** The last request of a session that ended with a tool being refused, or null. */
  lastRequest(id: string): string | null {
    const lines = this.store.transcript(id);
    const at = lines.map((l) => l.startsWith('you> ')).lastIndexOf(true);
    if (at < 0 || !lines.slice(at).some((l) => l.includes('was not allowed'))) return null;
    return this.lastAsked(id);
  }

  /** The last request typed in a session, whole. */
  lastAsked(id: string): string | null {
    const lines = this.store.transcript(id);
    const at = lines.map((l) => l.startsWith('you> ')).lastIndexOf(true);
    if (at < 0) return null;
    const request = [lines[at]!.slice(5)];
    for (const l of lines.slice(at + 1)) { if (!l.startsWith('     ')) break; request.push(l.slice(5)); }
    return request.join('\n');
  }

  /** The lines of each sub-agent: the step that started it and the indented lines it wrote. */
  subAgents(id: string): { title: string; lines: string[] }[] {
    return subAgentsOf(this.store.transcript(id));
  }

  rows(account: string, provider: PaneProvider, width: number, height: number, running: readonly string[], back = 0): PaneRow[] {
    const session = this.current(account, provider);
    const room = Math.max(20, width - (this.open ? SIDE + 3 : 1));
    const subs = this.subAgents(session.id);
    const source = this.sub && subs[this.sub - 1] ? [`sub-agent ${this.sub}: ${subs[this.sub - 1]!.title}   (sub off shows everything)`, ...subs[this.sub - 1]!.lines] : this.store.transcript(session.id);
    const text = showTranscript(source, room);
    const waited = this.waited.get(session.id);
    if (waited) {
      const spin = `${SPIN[Math.floor(Date.now() / 120) % SPIN.length]} ${Math.round((Date.now() - waited.since) / 1000)}s · waiting for ${waited.what}`.slice(0, room);
      text.push({ text: spin, spans: [{ t: spin, c: 'yellow' }] });
    } else if (this.busy(session.id, running)) text.push({ text: activity(source, session.at, Date.now()).slice(0, room), spans: [{ t: activity(source, session.at, Date.now()).slice(0, room), c: 'yellow' }] });
    // The session's own title stands apart from what was said in it, and stays while that scrolls.
    const name = session.title === 'new session' ? 'New session' : session.title;
    const named = `▌ ${name}`.slice(0, room);
    const which = `   ${session.id}`.slice(0, Math.max(0, room - named.length));
    const head: Shown[] = [{ text: `${named}${which}`, spans: [{ t: named, c: 'cyan', bold: true }, { t: which, c: 'darkgray' }] }, { text: '▔'.repeat(room), spans: [{ t: '▔'.repeat(room), c: 'cyan' }] }];
    const lines = Math.max(1, height - head.length);
    this.mostBack = Math.max(0, text.length - lines);
    const end = Math.max(Math.min(lines, text.length), text.length - back);
    const empty = [`${session.provider} ${session.id}: ${session.edits ? 'may edit files' : 'reads only (edits on to let it change files)'}`, 'it is told the shared context of this repository, the same for every agent and session', '', 'Type a request and press Enter.', 'Try:  explain what this project does', '      review my uncommitted changes', '      /usage  /resume  /model  /login  /help'];
    const body: (Shown | { text: string; spans?: undefined })[] = [...head, ...(text.length ? text.slice(Math.max(0, end - lines), end) : empty.map((t) => ({ text: t })))];
    this.detailsShown = false;
    const side = this.open ? this.sidebar(account, session, subs, height, running) : [];
    return Array.from({ length: height }, (_, i) => ({ left: (body[i]?.text ?? '').slice(0, room), spans: body[i]?.spans, mine: body[i]?.text.startsWith('❯'), right: side[i]?.right ?? '', heading: side[i]?.heading, active: side[i]?.active, session: side[i]?.session, sub: side[i]?.sub, action: side[i]?.action }));
  }

  /** Whether the account's details are on screen beside the conversation, as last drawn. */
  detailsShown = false;
  /** How far back the open conversation can be scrolled before its first line is at the top, as last drawn. */
  mostBack = 0;

  /** What is known about the connected accounts, as the screen last learned it. */
  accounts: readonly Account[] = [];

  /** The model a session really runs: chosen, reported, last reported to this account, or the program's own setting. */
  modelName(account: string, session: PaneSession): string | undefined {
    return session.model ?? session.activeModel
      ?? this.sessionsOf(account).filter((s) => !s.model && s.activeModel).sort((a, b) => b.at - a.at)[0]?.activeModel
      ?? configuredModel(session.provider, accountEnv(account));
  }

  /** The open account at a glance: who and what plan, how much of its limits and of this conversation's window is used. */
  private details(account: string, session: PaneSession): string[] {
    const who = this.accounts.find((a) => a.id === account);
    const store = new AgentOpsStore();
    const l = limits(store, account || session.provider, Date.now());
    const { used, window } = session.context ?? {};
    // A window the program has not stated for this session is taken from the account's latest on the same model.
    const size = window ?? this.sessionsOf(account).filter((s) => s.activeModel === session.activeModel && s.context?.window).sort((a, b) => b.at - a.at)[0]?.context?.window;
    const known = (v: string) => (v === '?' ? 'not reported yet' : v);
    return [
      `${ICONS[session.provider] ?? ''}  ${session.provider}${who?.own ? ' · this computer’s sign-in' : ''}`,
      ...(who?.signedOut ? ['not signed in: /login'] : []),
      ...(who?.name ? [who.name] : []),
      `plan      ${who?.plan ?? 'not reported'}`,
      `5 hours   ${known(l.session)}`,
      `week      ${known(l.week)}`,
      `context   ${used === undefined ? 'not reported yet' : size ? `${tokens(used)} / ${tokens(size)} (${Math.round((used / size) * 100)}%)` : `${tokens(used)} / limit not reported`}`,
      `model     ${this.modelName(account, session) ?? 'named after the first reply'}`,
      `thinking  ${session.effort ?? 'default'}`,
      `session   ${session.id} · ${session.edits ? 'may edit files' : 'read only'}`,
      ...(session.from ? [`carries   ${session.from}`] : []),
    ];
  }

  private runCache = new Map<string, { at: number; lines: string[] }>();
  /** The latest run's rows, read at most once a second: the sidebar is drawn far more often than a run changes. */
  private runRows(session: string): string[] {
    const hit = this.runCache.get(session);
    if (hit && Date.now() - hit.at < 1000) return hit.lines;
    let lines: string[];
    try { lines = sideRunLines(new RunStore(this.store.root, this.store.home).latest(session)); } catch (err) { lines = [`  runs unreadable: ${(err as Error).message}`.slice(0, SIDE)]; }
    this.runCache.set(session, { at: Date.now(), lines });
    return lines;
  }

  /** The sidebar: sessions above; below them, held at the bottom, the open session's sub-agents and test runs. */
  private sidebar(account: string, session: PaneSession, subs: { title: string; lines: string[] }[], height: number, running: readonly string[]): PaneRow[] {
    const row = (right: string, more: Partial<PaneRow> = {}): PaneRow => ({ left: '', right: right.slice(0, SIDE), ...more });
    const mark = (tests?: string) => (tests === 'passed' ? 'tests✓ ' : tests === 'failed' ? 'tests✗ ' : '');
    const mine = this.listed(account);
    const fold = (section: 'sessions' | 'subs') => (this.folded.has(section) ? '▸' : '▾');
    // Offered under the open session only, so what it deletes is never in doubt; asking says plainly what happens next.
    const removal = (s: PaneSession): PaneRow[] => (this.doomed === s.id
      ? [row(`    Delete ${s.id} for good?`, { heading: true }), row(`    [ yes, delete ${s.id} ]`, { action: 'delete' }), row('    [ no, keep it ]', { action: 'keep' })]
      : [row(`    [delete ${s.id}]`, { action: 'delete' })]);

    const lower: PaneRow[] = [row('─'.repeat(SIDE)), row(`${fold('subs')} Sub-agents of ${session.id} (${subs.length})`, { action: 'fold-subs', heading: true })];
    if (!this.folded.has('subs')) {
      if (!subs.length) lower.push(row('  none yet'));
      else lower.push(row(`  ${this.sub ? ' ' : '>'} whole conversation`, { session: session.id, sub: 0, active: !this.sub }),
        ...subs.map((a, i) => { const s = stateOf(a.lines, false); return row(`  ${this.sub === i + 1 ? '>' : ' '} ${i + 1} ${mark(s.tests)}${a.title}`, { session: session.id, sub: i + 1, active: this.sub === i + 1 }); }));
      const runs = this.store.transcript(session.id).map((l) => l.trimStart()).filter((l) => l.startsWith('-- tests ')).slice(-2);
      if (runs.length) lower.push(row('  Test runs'), ...runs.map((l) => row(`    ${l.slice(9)}`)));
    }
    const run = this.runRows(session.id);
    lower.push(row('─'.repeat(SIDE)), row(`This run · ${session.id}`, { heading: true }), ...run.map((t) => row(t)));
    // Shown only once a route is set, so a session that never uses stages has no extra rows.
    if (session.stages) lower.push(row('─'.repeat(SIDE)), row(`Stages · ${session.id}`, { heading: true }), ...(['plan', 'implement', 'review'] as const).map((st) => row(`  ${st.padEnd(10)} ${session.stages?.[st] ?? 'automatic'}`)));
    // The account's details sit at the foot, where there is room for them beside the sessions.
    const about = [row('─'.repeat(SIDE)), row(`Account · ${account || session.provider}`, { heading: true }), ...this.details(account, session).map((t) => row(`  ${t}`))];
    const kept = lower.slice(0, Math.max(3, Math.floor(height / 2)));
    const below = kept.length + about.length <= Math.floor(height * 0.6) ? [...kept, ...about] : kept;
    this.detailsShown = below.length > kept.length;

    const upper: PaneRow[] = [row(`Sessions · ${account || 'no account'}`.padEnd(SIDE - 8) + '[hide ›]', { action: 'hide', heading: true }), row(`${fold('sessions')} Started in OneCrew (${mine.length})`, { action: 'fold-sessions', heading: true })];
    void this.lookOutside(account, session.provider);
    const others = this.outsideOf(account);
    const most = Math.max(2, Math.floor(height / 6));
    // The numbers run through both groups, so /resume o<number> means the row that shows it.
    const group = (key: 'outside' | 'elsewhere', title: string, elsewhere: boolean): PaneRow[] => {
      const list = others.map((o, i) => ({ o, i })).filter(({ o }) => !!o.elsewhere === elsewhere);
      if (!list.length) return [];
      const openAt = list.findIndex(({ o }) => o.id === session.adopted);
      const first = Math.max(0, Math.min(list.length - most, openAt - Math.floor(most / 2)));
      return [row(`${this.folded.has(key) ? '▸' : '▾'} ${title} (${list.length})`, { action: `fold-${key}`, heading: true }),
        ...(this.folded.has(key) ? [] : list.slice(first, first + most).flatMap(({ o, i }): PaneRow[] => {
          const open = o.id === session.adopted;
          return [row(`${open ? '>' : ' '} o${i + 1} ${elsewhere && o.dir ? `${o.title.slice(0, 18)} · ${basename(o.dir)}` : o.title}`, { action: `outside:${o.id}`, ...(open ? { active: true } : {}) }), ...(open ? removal(session) : [])];
        }))];
    };
    const away: PaneRow[] = [...group('outside', 'Outside, this project', false), ...group('elsewhere', 'Outside, other projects', true)];
    if (!this.folded.has('sessions')) {
      upper.push(row('  [ + new session ]', { action: 'new' }));
      const room = Math.max(1, height - upper.length - below.length - away.length);
      const at = mine.findIndex((s) => s.id === session.id);
      const first = Math.max(0, Math.min(mine.length - room, at - Math.floor(room / 2)));
      for (const s of mine.slice(first, first + room)) {
        const { state, steps, tests } = stateOf(this.store.transcript(s.id), running.includes(`agent:${s.id}`));
        const del = s.id === session.id ? removal(s) : [];
        upper.push(row(`${s.id === session.id ? '>' : ' '} ${s.id} ${pendingAsk(this.store, s.id) ? 'asks you' : state} ${mark(tests)}${steps ? `${steps} steps ` : ''}${s.title}`, { session: s.id, active: s.id === session.id }), ...del);
      }
    }
    upper.push(...away);
    const gap = Math.max(0, height - upper.length - below.length);
    return [...upper, ...Array.from({ length: gap }, () => row('')), ...below].slice(0, height);
  }

  /** Commands typed in a session that are answered by the product, so are not in its transcript. */
  private typed = new Map<string, string[]>();

  /** What was typed in a session, oldest first: its requests from the transcript, then this run's own commands. */
  asked(id: string): string[] {
    const all = [...this.store.transcript(id, 2000).filter((l) => l.startsWith('you> ')).map((l) => l.slice(5)), ...(this.typed.get(id) ?? [])];
    return all.filter((l, i) => l !== all[i + 1]);
  }

  /** Handles a line typed in the Agents tab. Returns what to tell the person, '' when a request was started, or null when
   * the line is the deck's own command. */
  async handle(line: string, account: string, provider: PaneProvider, client: Pick<Client, 'call' | 'root'>, open: Opener = openVendorWindow, run: Runner = runInside): Promise<string | null> {
    const [verb = '', ...rest] = line.trim().split(/\s+/);
    const session = this.current(account, provider);
    const job = `agent:${session.id}`;
    // Not an answer to a running command: that may be a sign-in code, which is never kept.
    if (line.startsWith('/') && !this.live.has(session.id)) this.typed.set(session.id, [...(this.typed.get(session.id) ?? []), line.trim()].slice(-50));
    if (line.startsWith('/')) return this.slash(line.trim(), account, provider, session, client, open, run);
    const waiting = this.live.get(session.id);
    if (waiting && verb === 'stop' && !rest.length) { waiting.stop(); return 'stopped'; }
    // An answer to the running subcommand. It is not written to the transcript: it may be a sign-in code.
    if (waiting && !DECK_VERBS.includes(verb)) { waiting.send(line.trim()); return 'sent'; }
    const asked = /^(yes|no|always|modify|cancel)$/.test(line.trim()) ? pendingAsk(this.store, session.id) : null;
    if (asked) {
      answerAsk(this.store, session.id, line.trim() as Answer);
      return line.trim() === 'no' ? `${asked} refused` : line.trim() === 'modify' ? `${asked} refused; the agent was asked for another way` : line.trim() === 'cancel' ? `${session.id} is being stopped` : line.trim() === 'always' ? `${session.id} may use ${asked} from now on` : `${asked} allowed once`;
    }
    if (verb === 'sessions' && rest.length <= 1) {
      const want = rest[0] === 'show' ? true : rest[0] === 'hide' ? false : !this.open;
      this.setSessions(want);
      return want ? 'sessions shown beside the conversation' : 'sessions hidden; sessions show brings them back (or Alt+S)';
    }
    if (verb === 'session') {
      if (rest[0] === 'delete') return this.remove(rest[1] ?? session.id, account, client);
      if (rest[0] === 'new') return `new session ${this.fresh(account, provider).id}`;
      const wanted = this.sessionsOf(account).find((s) => s.id === rest[0] || s.id === `s${rest[0]}`);
      if (!wanted) return `no session ${rest[0] ?? ''} in ${account}: session new, or session <number>`;
      this.choose(wanted);
      return `session ${wanted.id}`;
    }
    if (verb === 'edits' && (rest[0] === 'on' || rest[0] === 'off')) {
      this.store.save({ ...session, edits: rest[0] === 'on' });
      return `${session.id} ${rest[0] === 'on' ? 'may now edit files in this workspace' : 'reads only'}`;
    }
    if (verb === 'continue' && rest.length === 1 && rest[0] === 'free') return this.carryFree(session, client);
    if (verb === 'continue' && rest.length === 1) return this.carryOn(rest[0]!, account, provider);
    if (verb === 'allow' && rest.length === 1 && /^[A-Za-z]\w*(\(.*\))?$/.test(rest[0]!)) {
      this.store.save({ ...session, allowed: [...new Set([...(session.allowed ?? []), rest[0]!])] });
      // The request that was refused is asked again, so allowing is the only thing to type.
      const again = this.lastRequest(session.id);
      if (!again) return `${session.id} may now use ${rest[0]}; ask again`;
      await this.handle(again, account, provider, client, open, run);
      return `${session.id} may now use ${rest[0]}; asking again`;
    }
    if (verb === 'tests' && !rest.length) {
      const runs = this.sessionsOf(account).flatMap((s) => this.store.transcript(s.id).map((l) => l.trimStart()).filter((l) => l.startsWith('-- tests ')).slice(-3).map((l) => `${s.id}  ${l.slice(3)}`));
      return runs.join('\n') || `no test run recorded for ${account} yet`;
    }
    if (verb === 'sub' && rest.length === 1) {
      const n = rest[0] === 'off' ? 0 : Number(rest[0]);
      if (rest[0] !== 'off' && !this.subAgents(session.id)[n - 1]) return `no sub-agent ${rest[0]} in ${session.id}`;
      this.sub = n;
      return n ? `showing sub-agent ${n}` : 'showing the whole conversation';
    }
    if (verb === 'thinking' && rest.length === 1) return this.slash(`/thinking ${rest[0]}`, account, provider, session, client, open, run);
    // What this session's folder has uncommitted, or one file's diff: answered here, never sent to the agent.
    if (verb === 'diff') return sessionDiffLines(this.store, session.id, rest.length ? line.trim().slice(4).trim() : undefined).join('\n');
    if (verb === 'note' && rest.length) { this.store.note(rest.join(' ')); return 'noted: every session is told this, whatever its provider or account'; }
    if (verb === 'window' && !rest.length) { open(provider, client.root, undefined, accountEnv(account), session.resume); return `${provider}'s own screen for ${account} opened in a separate window`; }
    if (verb === 'stop' && !rest.length) { await client.call('stop', { names: [job] }); clearAsk(this.store, session.id); new RunStore(this.store.root).cancelSession(session.id); return `stopped ${session.id}`; }
    // Bare `usage` here means this account's usage, as the program itself reports it.
    if (line.trim() === 'usage') return this.slash('/usage', account, provider, session, client, open, run);
    // What OneCrew OS tracked is its own command, never a request to the agent.
    if (/^(usage (report|kpi|audit|outcomes|budget|dashboard)( .*)?|capacity|capabilities( \w+)?)$/.test(line.trim())) return null;
    if (DECK_VERBS.includes(verb) && rest.length < 2) return null;
    return this.send(line.trim(), session, client);
  }

  /** Sends a request to an account whatever its words are, so it is never taken for a command of the deck. */
  async ask(request: string, account: string, provider: PaneProvider, client: Pick<Client, 'call' | 'root'>): Promise<string> {
    const session = this.current(account, provider);
    this.choose(session);
    return this.send(request, session, client);
  }

  /** `/handover <route> [task]`: gives a task to another agent now; without a task, the last request goes. */
  private async handOver(session: PaneSession, args: readonly string[], client: Pick<Client, 'call' | 'root'>): Promise<string> {
    const [spec = '', ...words] = args;
    const request = words.join(' ') || this.lastAsked(session.id) || '';
    if (!spec || !request) return 'which agent, and what: /handover <agent or account> <task>   (without a task, the last request goes)';
    const ops = this.ops ?? new AgentOpsStore();
    const mine = session.account || session.provider;
    const known = ops.accounts().filter((a) => a.enabled && a.id !== mine);
    let route;
    try { route = known.some((a) => a.id === spec && a.id !== a.provider) ? { account: spec } : parseRoute(spec); } catch (err) { return (err as Error).message; }
    const cwd = session.dir ?? this.store.root;
    // A size or a model of its own comes with the route; an agent alone gets the model its list names for this work.
    const found = walk([route], { accounts: capacities(ops, known, new Map(), Date.now()), catalog: ops.catalog(), now: Date.now(), forbidden: forbiddenProviders(cwd) });
    if (!found.taken) return `not handed over: ${found.passed[0]?.why ?? 'no such agent'}`;
    const { account, route: name } = found.taken;
    const set = found.taken.model ? found.taken : choiceFor(kindOf(request).kind, account.provider, ops.home, cwd, ops.catalog(), { account: account.id });
    this.store.save({ ...session, handover: { request, agreed: true, why: 'you asked for it', to: { account: account.id, provider: account.provider as PaneProvider, ...(set?.model ? { model: set.model } : {}), ...(set?.effort ? { effort: set.effort } : {}), route: name } } });
    return this.send(request, this.store.list().find((s) => s.id === session.id)!, client);
  }

  /** Starts a request in a session's own process. */
  private async send(request: string, session: PaneSession, client: Pick<Client, 'call' | 'root'>): Promise<string> {
    const job = `agent:${session.id}`;
    const status = await client.call<{ entries: { name: string; state: string }[] }>('status');
    if (this.starting.has(session.id) || status.entries.some((e) => e.name === job && e.state === 'running')) return `${session.id} is still answering; stop ends it`;
    this.starting.add(session.id);
    try {
      // Shown before the program has started, so what was typed is never out of sight.
      this.store.say(session.id, askedLines(request));
      this.store.save({ ...(this.store.list().find((s) => s.id === session.id) ?? session), at: Date.now() });
      this.store.put(session.id, request);
      await client.call('runAgent', { name: job, dir: client.root, entry: onecrewEntry(), args: ['agent', 'turn', session.id], env: { ...process.env } });
    } catch (err) {
      this.store.say(session.id, [`-- failed: ${(err as Error).message}`]);
      throw err;
    } finally { this.starting.delete(session.id); }
    return '';
  }

  /** Runs a vendor's subcommand behind the session, its output joining the conversation. Returns what to tell. */
  private inside(args: string[], account: string, provider: PaneProvider, session: PaneSession, root: string, run: Runner, shown = `${provider} ${args.join(' ')}`): string {
    if (this.live.has(session.id)) return `${session.id} is still running a command; stop ends it`;
    const usage = shown === `${provider} usage`;
    // Usage is a drawing: it is kept as written, not read as prose.
    this.store.say(session.id, [`you> ${shown}`, ...(usage ? ['```text'] : [])]);
    const running = run(provider, args, root, accountEnv(account), (lines) => this.store.say(session.id, usage ? usageBars(lines) : lines));
    this.live.set(session.id, running);
    this.waited.set(session.id, { what: shown, since: Date.now() });
    const end = (line: string) => this.store.say(session.id, [...(usage ? ['```'] : []), line]);
    void running.done.then((code) => end(code === 0 ? '-- done' : `-- failed: ${shown} ended with code ${code}`))
      .catch((err: Error) => end(`-- failed: ${err.message}`)).finally(() => { this.live.delete(session.id); this.waited.delete(session.id); });
    return usage ? `asking ${provider} for its usage…` : `${shown} is running here; type an answer if it asks, stop ends it`;
  }

  /** Signs an account in from its tab. */
  signIn(account: string, provider: PaneProvider, root: string, run: Runner = runInside): string {
    const args = subcommand(provider, '/login', []);
    const session = this.current(account, provider);
    this.choose(session);
    return args && provider !== 'opencode' ? this.inside(args, account, provider, session, root, run) : `${provider} signs in only in its own screen: type window to open it in a separate window`;
  }

  /** Slash commands: answered here, by the product or by the program behind this tab. Nothing leaves the product. */
  private async slash(line: string, account: string, provider: PaneProvider, session: PaneSession, client: Pick<Client, 'call' | 'root'>, open: Opener, run: Runner): Promise<string> {
    const [cmd = '', ...args] = line.split(/\s+/);
    const name = cmd.toLowerCase();
    switch (name) {
      case '/help':
        return `${PANE_HELP}\nHere: /clear  /resume [n]  /delete [n]  /model [name]  /kind [kind]  /mode [mode]  /handover <agent> [task]  /usage  /status  /permissions  /review  /login  /logout\n${provider}: ${VENDOR_COMMANDS[provider].join('  ')}`;
      case '/clear': case '/new':
        return `new session ${this.fresh(account, provider).id} for ${account}`;
      case '/delete':
        return this.remove(args[0] ?? session.id, account, client);
      case '/resume': {
        await this.lookOutside(account, provider);
        if (!args[0]) return [...this.sessionsOf(account).map((s) => `${s.id === session.id ? '>' : ' '} ${s.id}  ${s.title}`), ...this.outsideOf(account).map((o, i) => `  o${i + 1}  ${o.title}   (${o.elsewhere ? `other project: ${o.dir ?? 'unknown'}` : 'outside'})`), 'Continue one: /resume <number>, or /resume o<number> for one from outside'].join('\n');
        if (/^o\d+$/.test(args[0])) { const one = this.outsideOf(account)[Number(args[0].slice(1)) - 1]; return one ? this.adopt(account, provider, one.id) : `no outside conversation ${args[0]}`; }
        return (await this.handle(`session ${args[0]}`, account, provider, client, open, run)) ?? '';
      }
      case '/model': {
        if (!args[0]) return `model: ${this.modelName(account, session) ?? 'the account’s own, named after the first reply'}   (type /model and a space to choose)`;
        const base = { ...session, model: undefined, routed: undefined, kinds: undefined, activeModel: undefined };
        if (args[0] === 'auto') { this.store.save({ ...base, mode: session.mode === 'pinned' ? undefined : session.mode }); return `${session.id}: each request uses the model your list names for its kind of work (onecrew models)`; }
        if (args[0] === 'default') { this.store.save({ ...base, mode: 'pinned' }); return `${session.id} stays on the account's default model until /model auto`; }
        this.store.save({ ...base, model: args[0] });
        return `${session.id} stays on ${args[0]} until /model auto`;
      }
      case '/kind': {
        if (!args[0]) return `next request: ${session.kind ? `${session.kind} (you said so)` : 'its kind is read from what it asks'}   (change: /kind ${TASK_KINDS.join('|')}, or auto)`;
        if (args[0] !== 'auto' && !isKind(args[0])) return `"${args[0]}" is not a kind of work: ${TASK_KINDS.join(', ')}, or auto`;
        this.store.save({ ...session, kind: args[0] === 'auto' ? undefined : args[0] as TaskKind });
        return args[0] === 'auto' ? `${session.id}: the kind of each request is read from what it asks` : `${session.id}: the next request is ${args[0]} work`;
      }
      case '/mode': {
        const ops = this.ops ?? new AgentOpsStore();
        if (!args[0]) return `${session.id}: ${modeOf(session, ops)}   (ask: a task that suits another agent waits for your yes; auto: it is handed over; pinned: it stays here. Change: /mode ask|auto|pinned)`;
        if (!(SESSION_MODES as readonly string[]).includes(args[0])) return `mode is one of ${SESSION_MODES.join(', ')}`;
        this.store.save({ ...session, mode: args[0] as SessionMode });
        return `${session.id}: ${args[0] === 'ask' ? 'a task that suits another agent waits for your yes' : args[0] === 'auto' ? 'a task that suits another agent is handed over and its result comes back' : 'every task stays on this agent and its model'}`;
      }
      case '/handover': return this.handOver(session, args, client);
      case '/effort': case '/thinking': {
        if (provider === 'gemini') return 'gemini has no thinking setting that can be set from here';
        if (!['low', 'medium', 'high', 'default'].includes(args[0] ?? '')) return `thinking: ${session.effort ?? 'default'}   (change: /thinking low|medium|high|default)`;
        this.store.save({ ...session, effort: args[0] === 'default' ? undefined : args[0] });
        return `${session.id} thinking: ${args[0]}`;
      }
      case '/status':
        return `${account} (${provider}) · ${session.id} · ${session.edits ? 'may edit files' : 'read only'} · ${this.modelName(account, session) ?? 'model named after the first reply'}`;
      case '/permissions':
        if (args.length) return (await this.handle(args.join(' '), account, provider, client, open, run)) ?? '';
        return `${session.id}: ${session.edits ? 'may edit files' : 'read only'}; allowed tools: ${session.allowed?.join(', ') || 'none'}   (type /permissions and a space to change)`;
      case '/review':
        return (await this.handle('review my uncommitted changes', account, provider, client, open, run)) ?? '';
      case '/plan-with': case '/implement-with': case '/review-with': {
        const r = setStage(session, name.slice(1, -5) as 'plan' | 'implement' | 'review', args.join(' '));
        if (r.session !== session) this.store.save(r.session);
        return r.answer;
      }
      case '/stages':
        return showStages(session);
      case '/staged': {
        const request = args.join(' ');
        if (!request) return 'give the request: /staged <what to do>. Plan and review only read; the implementation may change files.';
        if (!session.edits) return `${session.id} is read only, so the implement stage cannot change anything. Allow edits first: /permissions edits on`;
        const r = await runStaged(request, session, client.root, undefined, this.stagedSeams, new RunStore(this.store.root, this.store.home)).catch((e: Error) => ({ text: `staged run failed: ${e.message}`, ok: false }));
        return r.text;
      }
      case '/usage':
        if (args[0] === 'tracked') return recordedFor(account || provider);
        break;
    }
    // Claude answers its other commands in the conversation, and says itself when one is not offered there.
    if (provider === 'claude' && !['/login', '/logout', '/usage'].includes(name)) return (await this.send(line, session, client)) ?? '';
    const own = subcommand(provider, name, args);
    if (own) return this.inside(own, account, provider, session, client.root, run, name === '/usage' ? `${provider} usage` : undefined);
    if (this.reported(account).some((c) => `/${c.replace(/^\//, '')}` === cmd)) return (await this.send(line, session, client)) ?? '';
    if (name === '/usage' || name === '/stats') return `${provider} shows its account limits only in its own screen. Tracked here:\n${await recordedFor(account || provider)}\nType window to see them there.`;
    return `${name} is drawn only by ${provider}'s own full screen, which cannot run inside this tab.\nType window to open that screen in a separate window; this one stays.`;
  }
}
