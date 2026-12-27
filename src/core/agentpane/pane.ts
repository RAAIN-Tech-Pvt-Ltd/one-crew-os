/**
 * The Agents tab: one tab for every connected coding agent account, whatever its provider. The accounts sit across the
 * top; each account has its own sessions; the repository's context is shared by all of them. Slash commands are run
 * here when the product can do them, and typed into the account's own window when only the program can.
 */
import { displayWidth } from '../../ui/ansi.ts';
import { RunStore } from '../runs/store.ts';
import { basename, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import type { Client } from '../daemon/client.ts';
import { onecrewEntry } from '../entry.ts';
import { sideRunLines } from '../runs/side.ts';
import { answerAsk, clearAsk, pendingAsk, type Answer } from './permit.ts';
import { isFreeModel, judgeOpencode } from '../agentops/fallback.ts';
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
import { askedLines, PaneStore, SCREEN_LINES, SESSION_MODES, type PaneSection, type PaneSession } from './sessions.ts';
import { ALLOWABLE, changed } from './session-set.ts';
import { showTranscript, type Shown, type Span, wrapSpans } from './markdown.ts';
import { fitOpencode } from './opencode.ts';
import { history, listOutside, type Outside } from './external.ts';
import { heldOutside, listChats, type Chat } from './history.ts';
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
import { porcelainPath, sessionDiffLines } from './board.ts';
import { CARD_SETTLES_MS, drawCard, offers, questionOf, type Card, type Question } from './card.ts';
import { inOrder, sessionCells, windowed, type Cell, type ListedOutside, type ListedSession } from './list.ts';
import { conversation, type Entry } from './conversation.ts';
import { foldQuestions, foldSteps } from './steps.ts';
import { arrange as readable, isSaid, taskOf, tookOf, toolName } from './transcript.ts';

/** The slash commands that start with what is typed, for the account's provider; all of them when only `/` is typed. */
export function slashMatches(provider: PaneProvider, typed: string, width: number, reported: readonly string[] = []): string {
  const word = typed.split(/\s/)[0]!.toLowerCase();
  const hits = slashCommands(provider, reported).filter((c) => c.startsWith(word));
  const text = hits.length ? `${provider} commands: ${hits.join('  ')}` : `no ${provider} command starts with ${word}; type / for all of them`;
  return text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;
}

export const PANE_HELP = 'Shift+Tab edits  ·  / commands  ·  @ files  ·  ! shell  ·  Alt+Enter new line  ·  Alt+N new  ·  Alt+↑↓ sessions  ·  Alt+I details';

/** The model a session runs and how hard it thinks: what the program reported, else what was chosen. */
export const modelOf = (s: Pick<PaneSession, 'model' | 'effort' | 'activeModel' | 'routed'>): string => `model ${s.activeModel ?? s.model ?? s.routed?.model ?? 'default'} · thinking ${s.effort ?? s.routed?.effort ?? 'default'}`;
/** How wide the list of sessions and the details are, and from what width there is room for one, or for both. */
export const NAV = 32;
export const INFO = 36;
export const TWO_FROM = 84;
export const THREE_FROM = 118;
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

/** The models to choose from: the catalog's, and an OpenCode account's own. A free one says where it is hosted, and whether the trust filter lets it run. */
function modelsOf(provider: PaneProvider): [string, string][] {
  const ops = new AgentOpsStore();
  const known = ops.catalog().filter((m) => m.provider === provider).map((m): [string, string] => [m.model, `${m.tier} tier`]);
  if (provider !== 'opencode') return known;
  const own = ops.accounts().filter((a) => a.enabled && a.provider === 'opencode').flatMap((a) => a.models ?? []);
  const { freeModels } = ops.settings();
  return [...new Map([...own.map((m): [string, string] => [m, 'your account\'s model']), ...known])].map(([model, about]) => {
    if (!isFreeModel(model)) return [model, about];
    const v = judgeOpencode(model, freeModels);
    return [model, `free, ${v.origin}${v.allowed ? '' : '; not on your trusted list'}`];
  });
}

/** What can be set or asked with a command, for the account's program. */
function choices(provider: PaneProvider, command: string): [string, string][] {
  if (command === 'mode') return [['ask', 'a task that suits another agent waits for your yes'], ['auto', 'it is handed over and comes back'], ['pinned', 'every task stays here']];
  if (command === 'kind') return [...TASK_KINDS.map((k): [string, string] => [k, KINDS[k].what]), ['auto', 'read from what the request asks']];
  if (command === 'model') return [...modelsOf(provider), ['auto', 'the one your list names for each kind of work'], ['default', 'the account\'s own default']];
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
/** One row of the screen: the list of sessions, the conversation, and the details of the open session. */
/** What was said, whole, and where the part on screen starts in it: text is selected from it past the edge of the screen. */
export interface TalkText { rows: readonly Shown[]; top: number; head: number; seen: number }
export interface PaneRow { nav?: Cell; left: string; spans?: Span[]; mine?: boolean; /** The run of steps this row opens. */ fold?: number; info?: Cell }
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

/** The width from which the button of the session list has words. */
const WORDS_FROM = 140;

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

/**
 * The accounts as a row of tabs with a line under it, heavy below the open one; where a click on each lands (1 based).
 * `hidden` says whether the list of sessions is, for the button that shows or hides it; without it there is no button.
 */
export function accountStrip(accounts: Account[], active: string, width: number, hidden?: boolean, order: readonly string[] = []): Strip {
  return chipStrip(arrange([
    // First, above the list itself: the end of the row is cut off when there are many accounts. Without room for its
    // words it is the sign alone, so it does not push the others off.
    ...(hidden === undefined ? [] : [{ id: '+sessions', label: width < WORDS_FROM ? '☰' : hidden ? '☰ Show sessions' : '☰ Hide sessions' }]),
    { id: OVERVIEW, label: 'Overview' },
    { id: CONTEXT, label: 'Context' },
    { id: HISTORY, label: 'History' },
    ...accounts.map((a) => ({ id: a.id, label: `${a.id === active ? '●' : '○'} ${accountName(a)}${a.signedOut ? ' · signed out' : ''}` })),
    { id: '+add', label: '+ Add account' },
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
  const said = lines.slice(lines.map((l) => l.startsWith('you> ')).lastIndexOf(true) + 1);
  const steps = said.filter((l) => /^ *> [A-Za-z_]/.test(l)), last = said.findLast((l) => l.trim() && !/^(⎿ |±|☰)/.test(l)) ?? '';
  // A step that has ended is over: the agent is reading what it gave back.
  const over = /^⎿\d+ /.test(last), step = steps.at(-1)?.trim().slice(2) ?? '';
  const [name = '', ...about] = step.split(' ');
  const doing = !last || last.startsWith('     ') || over ? 'thinking' : /^ *> /.test(last) ? `${toolName(name)} ${about.join(' ')}`.trimEnd() : steps.length && !isSaid(last) && !/^\w/.test(last) ? 'working' : 'writing';
  const plan = readable(said).flatMap((l) => taskOf(l) ?? []), at = plan.findIndex((t) => t.status === 'in_progress');
  const progress = plan.length ? ` · task ${at < 0 ? plan.filter((t) => t.status === 'completed').length : at + 1} of ${plan.length}${at < 0 ? ' done' : `: ${plan[at]!.title}`}` : '';
  return `${SPIN[Math.floor(now / 120) % SPIN.length]} ${tookOf(Math.max(0, now - since)) || '0s'} · ${steps.length ? `step ${steps.length} · ` : ''}${doing}${progress}`;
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

/** The rows of the input with one line typed: the box, then the line under it. */
export const INPUT_ROWS = 4;
/** A longer text grows the box this far, then scrolls inside it. */
export const MOST_INPUT = 8;

/** The typed text as rows no wider than `room`, and the row and column the cursor is on. */
export function inputLines(typed: string, room: number, cursor = typed.length): { rows: string[]; row: number; column: number } {
  const rows = [''];
  let row = 0, column = 0, at = 0, wide = 0;
  for (const ch of typed) {
    const w = ch === '\n' ? 0 : displayWidth(ch);
    if (ch !== '\n' && wide + w > room) { rows.push(''); wide = 0; }
    if (at === cursor) { row = rows.length - 1; column = wide; }
    if (ch === '\n') { rows.push(''); wide = 0; } else { rows[rows.length - 1] += ch; wide += w; }
    at += ch.length;
  }
  if (cursor >= at) { row = rows.length - 1; column = wide; }
  if (rows.length <= MOST_INPUT) return { rows, row, column };
  const top = Math.max(0, Math.min(rows.length - MOST_INPUT, row - MOST_INPUT + 1));
  return { rows: rows.slice(top, top + MOST_INPUT), row: row - top, column };
}

/** The hints under the input, whole: those that do not fit are left out from the end, and a lone long one ends with an ellipsis. */
export function hintLine(text: string, width: number): string {
  if (text.length <= width) return text;
  const ends = [...text.matchAll(/ {2}[|·] {2}/g)].map((m) => m.index).filter((at) => at <= width);
  return ends.length ? text.slice(0, ends.at(-1)) : `${text.slice(0, Math.max(0, width - 1))}…`;
}

/** The one input of the deck, the same on every tab: a rounded box whose title says what Enter does there. */
export function inputFrame(typed: string, width: number, o: InputBox, cursor?: number): { rows: BoxRow[]; column: number; row: number } {
  const inner = Math.max(20, width - 4);
  const room = inner - 2;
  const text = inputLines(typed, room - 1, cursor);
  const edge = o.edge ?? 'cyan';
  const line = (l: string, i: number): BoxRow => {
    const t = typed ? l : o.hint.slice(0, room - 1);
    return { text: `│ ${i ? ' ' : '>'} ${t}${' '.repeat(Math.max(0, room - 1 - displayWidth(t)))}│`, color: typed ? 'gray' : 'darkgray' };
  };
  return {
    column: 5 + text.column,
    row: text.row,
    rows: [
      { text: `╭${titled(o.title, o.right ?? '', inner)}╮`, color: edge },
      ...text.rows.map(line),
      { text: `╰${'─'.repeat(inner)}╯`, color: edge },
      { text: hintLine(` ${o.below}`, width), color: o.notice ? 'yellow' : 'darkgray' },
    ],
  };
}

/** The input on an account's tab: what is typed there goes to that account. */
export function inputBox(typed: string, width: number, account: string, session: Pick<PaneSession, 'id' | 'provider' | 'edits' | 'model' | 'effort' | 'activeModel' | 'commands' | 'context' | 'limit'>, busy: boolean, notice?: string, detailed = false, question = false, card = false, cursor?: number): { rows: BoxRow[]; column: number; row: number } {
  const mode = `${session.edits ? 'may edit files' : 'read only'}${busy ? ' · answering, Esc stops it' : ''}`;
  return inputFrame(typed, width, {
    title: question ? 'answer' : card ? 'waiting for your answer above' : `ask ${account}${detailed ? '' : ` · ${modelOf(session)}`}`,
    // With the account's details beside the conversation, its usage is there and not on the box.
    right: detailed ? '' : usageOf(session),
    hint: question ? 'Type your answer' : card ? 'Press the key of your answer, or type yes or no' : `Ask ${PROVIDER_NAMES[session.provider]} anything, or type / for its commands`,
    // One row: a notice, the matching / commands while typing one, or what the session is and the keys.
    below: notice ?? (typed.startsWith('/') ? slashMatches(session.provider, typed, width - 2, session.commands) : `${mode}  |  ${PANE_HELP}`),
    notice: Boolean(notice),
    edge: busy || card ? 'yellow' : 'cyan',
  }, cursor);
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

/** Settings and views of a session: typed with a `/` in the message box, they are answered by the pane. */
const PANE_VERBS = ['session', 'sessions', 'edits', 'continue', 'allow', 'tests', 'sub', 'diff', 'note', 'window', 'stop', 'details', 'steps'];
/** The slash commands the pane answers itself, whatever program is behind the tab. */
const HERE = ['/help', '/clear', '/new', '/delete', '/resume', '/model', '/kind', '/mode', '/handover', '/switch', '/copy', '/effort', '/thinking', '/status', '/permissions', '/review', '/plan-with', '/implement-with', '/review-with', '/stages', '/staged', '/usage', '/login', '/logout'];

/** Where a line of the message box goes: to the agent, to the pane, or to OneCrew's own commands. */
export interface BoxLine { to: 'agent' | 'pane' | 'deck'; line: string }

/**
 * The message box talks to the agent. A `/` starts a command, `//` one of OneCrew's where the agent has the same name,
 * and `!` a shell command; moving to another screen and leaving work as everywhere else.
 */
export function boxLine(typed: string, provider: PaneProvider, reported: readonly string[], known: ReadonlySet<string>, now: { answering?: boolean; asked?: boolean; running?: boolean } = {}): BoxLine {
  const line = typed.trim();
  const [first = '', ...rest] = line.split(/\s+/);
  if (line.startsWith('!')) return { to: 'deck', line };
  if (line.startsWith('//')) return { to: 'deck', line: line.slice(2).trim() };
  if (line.startsWith('/')) {
    const verb = first.slice(1).toLowerCase();
    if (HERE.includes(first.toLowerCase())) return { to: 'pane', line };
    if (PANE_VERBS.includes(verb) && !(verb === 'stop' && rest.length)) return { to: 'pane', line: line.slice(1) };
    if (slashCommands(provider, reported).includes(first)) return { to: 'pane', line };
    return known.has(verb) || DECK_VERBS.includes(verb) ? { to: 'deck', line: line.slice(1) } : { to: 'pane', line };
  }
  if (now.running) return { to: 'pane', line };
  if (now.asked && /^(yes|no|always|modify|cancel)$/.test(line)) return { to: 'pane', line };
  if (now.answering && line === 'stop') return { to: 'pane', line };
  if (/^(quit|exit|home|tab( \S+){1,2})$/.test(line)) return { to: 'deck', line };
  return { to: 'agent', line };
}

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
    return heldOutside(this.store, this.outside.get(account)?.list ?? []);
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
    if (this.chosen.get(account) === wanted.id) { this.chosen.delete(account); this.sub = 0; }
    return `deleted ${wanted.id}; ${wanted.resume ? 'it is no longer listed here (the program keeps its own record of the conversation)' : 'nothing else was removed'}`;
  }

  /** A click on the cross of a row: asks first, in the list itself. */
  askDelete(what: string): void { this.doomed = what; }

  /** The yes under a row that was asked about. */
  async deleteAsked(client: Pick<Client, 'call'>): Promise<string> {
    const what = this.doomed;
    if (!what) return 'nothing is waiting to be deleted';
    if (what.startsWith('outside:')) { this.doomed = undefined; this.store.hide(what.slice(8)); return 'taken off this list; the program that holds the conversation keeps it'; }
    const s = this.store.list().find((x) => x.id === what);
    if (!s) { this.doomed = undefined; return 'that session was already deleted'; }
    return this.remove(s.id, s.account, client);
  }

  /** Deletes every session not used for so many days, on the second ask; the open one and any at work stay. */
  async removeOlder(days: number, account: string, client: Pick<Client, 'call'>): Promise<string> {
    const running = (await client.call<{ entries: { name: string; state: string }[] }>('status')).entries.filter((e) => e.state === 'running').map((e) => e.name);
    const old = this.store.list().filter((s) => s.id !== this.chosen.get(account) && this.store.used(s) && Date.now() - s.at > days * 86_400_000 && !running.includes(`agent:${s.id}`) && !this.live.has(s.id) && !pendingAsk(this.store, s.id));
    if (!old.length) return `no session was left alone for more than ${days} days`;
    const key = `older:${days}`;
    if (this.doomed !== key) { this.doomed = key; return `delete ${old.length} session${old.length === 1 ? '' : 's'} not used for ${days} days? Type it again to confirm: session delete older ${days}d`; }
    this.doomed = undefined;
    for (const s of old) this.store.remove(s.id);
    return `deleted ${old.length} session${old.length === 1 ? '' : 's'}`;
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
  private folded = new Set<PaneSection>(['outside']);
  fold(section: PaneSection): void { if (!this.folded.delete(section)) this.folded.add(section); this.keepLayout(); }
  /** Whether the details of the open session are shown at the right. */
  private info = false;
  get infoOpen(): boolean { return this.info; }
  /** On a narrow screen one pane is shown at a time: which one is in front of the conversation. */
  private peek?: 'nav' | 'info';
  private width = 200;
  /** How wide each pane is on a screen this wide; zero is not shown. */
  layoutFor(width: number): { nav: number; talk: number; info: number } {
    this.width = width;
    if (width < TWO_FROM) return this.peek === 'nav' ? { nav: width, talk: 0, info: 0 } : this.peek === 'info' ? { nav: 0, talk: 0, info: width } : { nav: 0, talk: width - 1, info: 0 };
    const info = this.info ? INFO : 0;
    const nav = this.open && (!info || width >= THREE_FROM) ? NAV : 0;
    return { nav, info, talk: width - (nav ? nav + 3 : 0) - (info ? info + 3 : 0) - (nav || info ? 0 : 1) };
  }
  /** Shows or hides the list or the details; where there is no room beside the conversation, in front of it. */
  toggle(which: 'nav' | 'info'): void {
    if (this.width < TWO_FROM) { this.peek = this.peek === which ? undefined : which; return; }
    // With room for one, the details take the list's place; asking for the list puts them away.
    if (which === 'nav' && this.info && this.width < THREE_FROM) { this.info = false; this.open = true; } else if (which === 'nav') this.open = !this.open; else this.info = !this.info;
    this.keepLayout();
  }
  /** Puts the conversation in front again; says whether something was in front of it. */
  closePeek(): boolean { const was = this.peek !== undefined; this.peek = undefined; return was; }

  /** The runs of steps that are open, by their place; Alt+T opens or folds them all. */
  private steps: Set<number> | 'all' = new Set();
  toggleSteps(at?: number): void {
    if (at === undefined) { this.steps = this.steps === 'all' ? new Set() : 'all'; return; }
    if (this.steps === 'all') this.steps = new Set();
    if (!this.steps.delete(at)) this.steps.add(at);
  }

  /** How far the list and the details are scrolled. */
  private navTop = 0;
  private infoTop = 0;
  scrollPane(which: 'nav' | 'info', by: number): void { if (which === 'nav') this.navTop = Math.max(0, this.navTop + by); else this.infoTop = Math.max(0, this.infoTop + by); }

  /** The question on screen, since when, and whether its details are open. */
  private card: { of: string; since: number; detailed: boolean } | undefined;
  private question(session: PaneSession): Question | null { return questionOf(this.store, session); }
  /** The card of the open session's question, or null when it asks nothing. */
  drawnCard(account: string, provider: PaneProvider, width: number): Card | null {
    const session = this.current(account, provider);
    const q = width > 0 ? this.question(session) : null;
    if (!q) { this.card = undefined; return null; }
    const of = `${session.id} ${q.tool} ${q.detail}`;
    if (this.card?.of !== of) this.card = { of, since: Date.now(), detailed: false };
    return drawCard(q, width, this.card.detailed);
  }
  /** Whether a key answers the card now: it is offered, and the card has been in sight long enough to be read. */
  cardTakes(account: string, provider: PaneProvider, key: string | undefined, now = Date.now()): boolean {
    if (!this.card || now - this.card.since < CARD_SETTLES_MS) return false;
    const q = this.question(this.current(account, provider));
    return q !== null && offers(q, key);
  }
  toggleCard(): void { if (this.card) this.card.detailed = !this.card.detailed; }

  /** A layout that cannot be written is still used for this run; it is only not remembered. */
  private keepLayout(): void { try { this.store.saveLayout({ open: this.open, info: this.info, folded: [...this.folded], ...(this.last ? { account: this.last } : {}) }); } catch { /* not remembered */ } }

  /** The commands the program reported for an account, from its latest session that heard them. */
  reported(account: string): string[] { return [...this.sessionsOf(account)].reverse().find((s) => s.commands?.length)?.commands ?? []; }
  constructor(root: string, store: PaneStore = new PaneStore(root)) {
    this.store = store;
    const kept = store.layout();
    if (kept) { this.open = kept.open; this.info = kept.info ?? false; if (kept.info !== undefined) this.folded = new Set(kept.folded); this.last = kept.account; }
  }

  /**
   * Carries on any session of the repository in this account, whatever provider or account it ran on and whether it
   * finished: a new session that is given that conversation, and the shared context, with its first request.
   */
  carryOn(which: string, account: string, provider: PaneProvider): string {
    const from = this.store.list().find((s) => s.id === which || s.id === `s${which}`);
    if (!from) return `no session ${which}: the Context tab lists every session`;
    if (from.account === account) { this.choose(from); return `${from.id} is a session of ${account}; opened it`; }
    const s = this.store.carryOn(from, provider, account);
    this.choose(s);
    return `${s.id} carries on ${from.id}; type what to do next`;
  }

  /** The account a typed command went to, for the screen to follow. */
  private moved?: Account;
  takeMoved(): Account | undefined { const m = this.moved; this.moved = undefined; return m; }

  /** Whether the accounts a new session can start with are listed under it. */
  private starting_ = false;
  /** The top row of the list: starts a session at once with one account, and asks which with more. */
  askNew(account: string, provider: PaneProvider): void { if (this.accounts.length > 1) this.starting_ = !this.starting_; else this.fresh(account, provider); }
  newWith(id: string): Account | undefined {
    const to = this.accounts.find((a) => a.id === id);
    this.starting_ = false;
    if (to) this.fresh(to.id, to.provider as PaneProvider);
    return to;
  }

  private copying: string | undefined;
  /** What `/copy` found, for the screen to put on the clipboard; asked for once. */
  takeCopy(): string | undefined { const t = this.copying; this.copying = undefined; return t; }
  /** The agent's last reply as it wrote it, without its steps. */
  lastReply(id: string): string {
    const parts = conversation(this.store.transcript(id, SCREEN_LINES)), said = (e: Entry[]): string => e.flatMap((x) => (x.kind === 'said' ? [x.text] : [])).join('\n\n');
    for (let end = parts.length; end > 0;) {
      const from = parts.slice(0, end).findLastIndex((x) => x.kind === 'you');
      const reply = said(parts.slice(from + 1, end));
      // An answer of the screen itself, such as to `/status`, is not what the agent said.
      if ((reply && !/^```text\n[\s\S]*\n```$/.test(reply)) || from < 0) return reply;
      end = from;
    }
    return '';
  }

  /** `/switch <account>`: carries the open conversation on with another account. Says what to tell, and the account to show. */
  moveTo(session: PaneSession, which: string): { said: string; to?: Account } {
    const others = this.accounts.filter((a) => a.id !== session.account);
    const to = others.find((a) => a.id === which) ?? others.find((a) => a.provider === which);
    if (!to) return { said: others.length ? `/switch <account>: ${others.map((a) => a.id).join(', ')}` : 'connect another account first: + Add account' };
    if (this.live.has(session.id) || this.starting.has(session.id) || this.busy(session.id, this.running)) return { said: `${session.id} is still answering; Esc stops it` };
    if (!this.store.used(session)) { this.fresh(to.id, to.provider as PaneProvider); return { said: `new session with ${accountName(to)}`, to }; }
    return { said: this.carryOn(session.id, to.id, to.provider as PaneProvider), to };
  }

  /** Where `continue free` reads accounts and the trust filter, and how it lists models; set apart in tests. */
  ops?: AgentOpsStore;
  spawner?: Spawner;

  /**
   * `continue free`: carries a session on to the first free OpenCode model the trust filter allows, with the request it
   * stopped on, its conversation and its edit setting. Offered when a session stops at its account's limit.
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

  choose(session: PaneSession): void { if (this.chosen.get(session.account) !== session.id) this.steps = new Set(); this.sub = 0; if (this.doomed !== session.id) this.doomed = undefined; this.chosen.set(session.account, session.id); }

  pick(session: PaneSession, sub = 0): void { this.choose(session); this.sub = sub; this.peek = undefined; }

  /** Moves through the list of sessions, in the order it shows them; the next one may be another account's. */
  step(account: string, provider: PaneProvider, by: number): PaneSession {
    const open = this.current(account, provider);
    if (by === 0) { this.pick(open); return open; }
    const order = inOrder(this.listing(account, open));
    if (!order.length) return open;
    const at = order.findIndex((s) => s.id === open.id);
    const to = order[at < 0 ? (by > 0 ? 0 : order.length - 1) : (at + by + order.length) % order.length]!;
    const next = this.store.list().find((s) => s.id === to.id)!;
    this.pick(next);
    this.follow = true;
    return next;
  }

  /** The services that run, as last drawn. */
  private running: readonly string[] = [];
  /** Whether the open session is to be brought into view in the list. */
  private follow = true;
  private seen = new Map<string, { at: number; failed: boolean; step: string }>();
  /** How a session ended or what it is doing, read at most once a second: the list is drawn far more often. */
  private stateNow(s: PaneSession, busy: boolean): { failed: boolean; step: string } {
    const hit = this.seen.get(s.id);
    if (hit && Date.now() - hit.at < 1000) return hit;
    const lines = this.store.transcript(s.id);
    const step = busy ? lines.slice(lines.map((l) => l.startsWith('you> ')).lastIndexOf(true) + 1).filter((l) => l.startsWith('> ')).at(-1)?.slice(2) ?? 'thinking' : '';
    const state = { at: Date.now(), failed: !busy && stateOf(lines, false).state === 'failed', step };
    this.seen.set(s.id, state);
    return state;
  }

  /** Every session of the connected accounts, with what each needs or does. */
  private listing(account: string, open: PaneSession): ListedSession[] {
    const mine = new Set([account, ...this.accounts.map((a) => a.id)]);
    return this.store.list().filter((s) => (this.accounts.length === 0 || mine.has(s.account)) && this.store.used(s)).map((s): ListedSession => {
      const q = this.question(s);
      const waited = this.waited.get(s.id);
      const busy = this.busy(s.id, this.running);
      const state = this.stateNow(s, busy);
      return {
        id: s.id, account: s.account, icon: ICONS[s.provider] ?? '·', title: s.title === 'new session' ? 'New session' : s.title, at: s.at,
        place: q ? 'asks' : busy ? 'works' : s.adopted ? 'outside' : 'recent',
        ...(q ? { now: `${q.tool} ${q.detail}`.trim() } : waited ? { now: `waiting for ${waited.what}` } : busy ? { now: state.step } : {}),
        ...(state.failed ? { failed: true } : {}), ...(s.id === open.id ? { open: true } : {}), ...(s.adopted ? { adopted: s.adopted } : {}),
      };
    });
  }

  /** The conversations held in the programs themselves, of every connected account. */
  private listedOutside(account: string, provider: PaneProvider): ListedOutside[] {
    const all = this.accounts.some((a) => a.id === account) ? this.accounts : [{ id: account, provider }, ...this.accounts];
    return all.flatMap((a) => {
      void this.lookOutside(a.id, a.provider as PaneProvider);
      return this.outsideOf(a.id).map((o): ListedOutside => ({ id: o.id, account: a.id, icon: ICONS[a.provider] ?? '·', title: o.title, at: o.at, ...(o.elsewhere ? { elsewhere: basename(o.dir ?? 'another project') } : {}) }));
    }).sort((a, b) => Number(Boolean(a.elsewhere)) - Number(Boolean(b.elsewhere)) || b.at - a.at);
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
    if (at < 0 || !lines.slice(at).some((l) => l.includes('was not allowed') || l.startsWith('-- refused: '))) return null;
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

  /** The screen, row by row. `foot` rows at the end of the conversation are left for the card. */
  rows(account: string, provider: PaneProvider, width: number, height: number, running: readonly string[], back = 0, foot = 0): PaneRow[] {
    this.running = running;
    const session = this.current(account, provider);
    const cols = this.layoutFor(width);
    // The last column stays free, so text never touches the edge of the screen or the line beside it.
    const room = Math.max(20, cols.talk - 1);
    const subs = this.subAgents(session.id);
    const busy = this.busy(session.id, running);
    const all = this.store.transcript(session.id, SCREEN_LINES);
    // The line being written is shown as it grows.
    if (busy) all.push(...this.store.drafted(session.id));
    const one = this.sub ? subs[this.sub - 1] : undefined;
    const source = one ? [`sub-agent ${this.sub}: ${one.title}   (/sub off shows everything)`, ...one.lines.map((l) => l.replace(/^ {4}/, ''))] : all;
    const text = [...this.conversationRows(source, Boolean(this.sub), busy, room)];
    const waited = this.waited.get(session.id);
    const doing = waited ? `${SPIN[Math.floor(Date.now() / 120) % SPIN.length]} ${Math.round((Date.now() - waited.since) / 1000)}s · waiting for ${waited.what}` : busy ? activity(source, session.at, Date.now()) : '';
    if (doing) text.push({ text: doing.slice(0, room), spans: [{ t: doing.slice(0, room), c: 'yellow' }] });
    for (const w of this.store.waitingIn(session.id)) text.push(...wrapSpans([{ t: `‖ sent next: ${w.split('\n')[0]}`, c: 'darkgray' }], room, 2));
    // The session's own title stands apart from what was said in it, and stays while that scrolls.
    const name = session.title === 'new session' ? 'New session' : session.title;
    const named = `▌ ${name}`.slice(0, room);
    const which = `   ${session.id}`.slice(0, Math.max(0, room - named.length));
    const head: Shown[] = [{ text: `${named}${which}`, spans: [{ t: named, c: 'cyan', bold: true }, { t: which, c: 'darkgray' }] }, { text: '▔'.repeat(room), spans: [{ t: '▔'.repeat(room), c: 'cyan' }] }];
    const lines = Math.max(1, height - head.length - foot);
    this.mostBack = Math.max(0, text.length - lines);
    const end = Math.max(Math.min(lines, text.length), text.length - back);
    const top = Math.max(0, end - lines);
    this.talk = cols.talk && text.length ? { rows: text, top, head: head.length, seen: Math.min(lines, text.length - top) } : null;
    const empty: Shown[] = [`Ask ${PROVIDER_NAMES[provider]} for something: a fix, a test, a review, an explanation.`, session.edits ? 'It may edit files here.' : 'It only reads. To let it change files: /edits on', 'It is told this repository’s shared context, like every other session.'].flatMap((l) => wrapLine(l, room)).map((l) => ({ text: l, spans: [{ t: l, c: 'gray' }] }));
    const body = cols.talk ? [...head, ...(text.length ? text.slice(top, end) : empty)] : [];
    this.detailsShown = cols.info > 0;
    const nav = cols.nav ? this.navCells(account, provider, session, cols.nav, height) : [];
    const info = cols.info ? this.infoCells(account, session, subs, cols.info, height) : [];
    return Array.from({ length: height }, (_, i) => ({
      left: (body[i]?.text ?? '').slice(0, room), spans: body[i]?.spans, mine: body[i]?.text.startsWith('❯'),
      ...(body[i]?.fold !== undefined ? { fold: body[i]!.fold } : {}), ...(nav[i] ? { nav: nav[i] } : {}), ...(info[i] ? { info: info[i] } : {}),
    }));
  }

  /** The conversation as it was last drawn, for selecting from; null when it is not on screen. */
  talk: TalkText | null = null;
  private drawn: { key: string; rows: Shown[] } = { key: '', rows: [] };
  /** The rows of a conversation. It is drawn again only when something in it changed: the screen repaints far more often. */
  private conversationRows(source: readonly string[], sub: boolean, busy: boolean, width: number): Shown[] {
    const key = `${width}|${sub}|${busy}|${this.steps === 'all' ? 'all' : [...this.steps].join()}|${source.join('\n')}`;
    if (this.drawn.key !== key) this.drawn = { key, rows: showTranscript(sub ? source : foldSteps(foldQuestions(readable(source)), this.steps, busy), width) };
    return this.drawn.rows;
  }

  private navCells(account: string, provider: PaneProvider, session: PaneSession, width: number, height: number): Cell[] {
    const all = sessionCells(this.listing(account, session), this.listedOutside(account, provider), width, { now: Date.now(), folded: this.folded.has('outside'), fresh: !this.store.used(session), ...(this.doomed ? { doomed: this.doomed } : {}),
      accounts: this.accounts.map((a) => ({ id: a.id, icon: ICONS[a.provider] ?? '·', name: accountName(a), ...(a.id === account ? { here: true } : {}), ...(a.signedOut ? { signedOut: true } : {}) })), choosing: this.starting_ });
    if (this.follow) {
      const at = all.findIndex((c) => c.session === session.id);
      if (at >= 0 && (at < this.navTop + 1 || at > this.navTop + height - 3)) this.navTop = at - Math.floor(height / 2);
      this.follow = false;
    }
    const seen = windowed(all, height, this.navTop, width);
    this.navTop = seen.top;
    return seen.cells;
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
      ...(session.from && session.from !== session.id ? [`carries   ${session.from}`] : []),
    ];
  }

  private runCache = new Map<string, { at: number; lines: string[] }>();
  /** The latest run's rows, read at most once a second: the screen is drawn far more often than a run changes. */
  private runRows(session: string): string[] {
    const hit = this.runCache.get(session);
    if (hit && Date.now() - hit.at < 1000) return hit.lines;
    let lines: string[];
    try { lines = sideRunLines(new RunStore(this.store.root, this.store.home).latest(session)); } catch (err) { lines = [`  runs unreadable: ${(err as Error).message}`]; }
    this.runCache.set(session, { at: Date.now(), lines });
    return lines;
  }

  private changes = new Map<string, { at: number; files: string[]; problem?: string }>();
  /** The uncommitted files of a session's folder, asked of Git in the background and again every five seconds. */
  private changedFiles(dir: string): { files: string[]; problem?: string } | undefined {
    const hit = this.changes.get(dir);
    if (!hit || Date.now() - hit.at > 5000) {
      this.changes.set(dir, { files: [], ...hit, at: Date.now() });
      execFile('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '--', '.'], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 5000 }, (err, out) => {
        this.changes.set(dir, { at: Date.now(), files: err ? [] : out.split('\n').filter(Boolean), ...(err ? { problem: 'not a Git repository, or Git did not answer' } : {}) });
      });
    }
    return hit;
  }

  /** The details of the open session: what it changed, what it ran, and the account it runs on. */
  private infoCells(account: string, session: PaneSession, subs: { title: string; lines: string[] }[], width: number, height: number): Cell[] {
    const row = (t: string, more: Partial<Cell> = {}): Cell => ({ t: t.length > width ? `${t.slice(0, width - 1)}…` : t.padEnd(width), c: 'gray', ...more });
    const head = (t: string): Cell[] => [row(''), row(t, { c: 'cyan', bold: true })];
    const mark = (tests?: string) => (tests === 'passed' ? '✓ ' : tests === 'failed' ? '✗ ' : '');
    const changed = this.changedFiles(session.dir ?? this.store.root);
    const out: Cell[] = [row(`${'Details'.padEnd(width - 8)}[close]`, { c: 'cyan', bold: true, action: 'close-info' })];
    out.push(...head(`Changed files${changed?.files.length ? ` (${changed.files.length})` : ''}`));
    if (changed?.problem) out.push(row(`  ${changed.problem}`, { c: 'darkgray' }));
    else if (!changed?.files.length) out.push(row('  nothing uncommitted', { c: 'darkgray' }));
    else out.push(...changed.files.slice(0, 12).map((l) => row(`  ${l.slice(0, 2).trim().padEnd(2)} ${porcelainPath(l)}`, { action: `diff:${porcelainPath(l)}` })), ...(changed.files.length > 12 ? [row(`  and ${changed.files.length - 12} more: /diff`, { c: 'darkgray' })] : []));
    const runs = this.store.transcript(session.id).map((l) => l.trimStart()).filter((l) => l.startsWith('-- tests ')).slice(-2);
    if (runs.length) out.push(...head('Test runs'), ...runs.map((l) => row(`  ${l.slice(9)}`, { c: /^failed/.test(l.slice(9)) ? 'red' : 'green' })));
    if (subs.length) {
      const at = (sub: number) => ({ session: session.id, account: session.account, sub, ...(this.sub === sub ? { c: 'cyan' as const } : {}) });
      out.push(...head(`Sub-agents (${subs.length})`), row(`${this.sub ? ' ' : '▌'} whole conversation`, at(0)), ...subs.map((a, i) => row(`${this.sub === i + 1 ? '▌' : ' '} ${i + 1} ${mark(stateOf(a.lines, false).tests)}${a.title}`, at(i + 1))));
    }
    out.push(...head('This run'), ...this.runRows(session.id).map((t) => row(t)));
    // Shown only once a route is set, so a session that never uses stages has no extra rows.
    if (session.stages) out.push(...head('Stages'), ...(['plan', 'implement', 'review'] as const).map((st) => row(`  ${st.padEnd(10)} ${session.stages?.[st] ?? 'automatic'}`)));
    out.push(...head(`Account · ${account || session.provider}`), ...this.details(account, session).map((t) => row(`  ${t}`)));
    const others = this.accounts.filter((a) => a.id !== session.account);
    if (others.length && this.store.used(session)) out.push(...head('Carry on with'), ...others.map((a) => row(`  ${ICONS[a.provider] ?? '·'} ${accountName(a)}`, { action: `move:${a.id}` })));
    if (this.store.used(session)) {
      out.push(...(this.doomed === session.id
        ? [...head(`Delete ${session.id} for good?`), row(`  [ yes, delete ${session.id} ]`, { c: 'red', action: 'delete' }), row('  [ no, keep it ]', { action: 'keep' })]
        : [row(''), row(`  [ delete ${session.id} ]`, { c: 'darkgray', action: 'delete' })]));
    }
    const seen = windowed(out, height, this.infoTop, width);
    this.infoTop = seen.top;
    return seen.cells;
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
    if (line.startsWith('!')) return null;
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
      return want ? 'sessions shown beside the conversation' : 'sessions hidden; Alt+S brings them back';
    }
    if (verb === 'details' && !rest.length) { this.toggle('info'); return ''; }
    if (verb === 'steps' && !rest.length) { this.toggleSteps(); return ''; }
    if (verb === 'session') {
      const older = rest[0] === 'delete' && rest[1] === 'older' ? /^(\d{1,4})d?$/.exec(rest[2] ?? '') : null;
      if (rest[1] === 'older') return older ? this.removeOlder(Number(older[1]), account, client) : 'session delete older <days>d';
      if (rest[0] === 'delete') return this.remove(rest[1] ?? session.id, account, client);
      if (rest[0] === 'new') {
        if (!rest[1]) return `new session ${this.fresh(account, provider).id}`;
        const to = this.newWith(rest[1]);
        return to ? `new session with ${accountName(to)}` : `no account is called ${rest[1]}: ${this.accounts.map((a) => a.id).join(', ')}`;
      }
      const wanted = this.sessionsOf(account).find((s) => s.id === rest[0] || s.id === `s${rest[0]}`);
      if (!wanted) return `no session ${rest[0] ?? ''} in ${account}: session new, or session <number>`;
      this.choose(wanted);
      return `session ${wanted.id}`;
    }
    if (verb === 'edits' && (rest[0] === 'on' || rest[0] === 'off')) {
      this.store.save(changed(session, { edits: rest[0] === 'on' }));
      return `${session.id} ${rest[0] === 'on' ? 'may now edit files in this workspace' : 'reads only'}`;
    }
    if (verb === 'continue' && rest.length === 1 && rest[0] === 'free') return this.carryFree(session, client);
    if (verb === 'continue' && rest.length === 1) return this.carryOn(rest[0]!, account, provider);
    if (verb === 'allow' && rest.length === 1 && ALLOWABLE.test(rest[0]!)) {
      this.store.save(changed(session, { allow: rest[0]! }));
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
    if (verb === 'stop' && !rest.length) { await client.call('stop', { names: [job] }); clearAsk(this.store, session.id); new RunStore(this.store.root).cancelSession(session.id); this.unsent = this.store.unwait(session.id).join('\n\n'); return `stopped ${session.id}`; }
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

  /** What was typed in the message box: an answer to the command that runs behind the session, or a request. */
  async say(line: string, account: string, provider: PaneProvider, client: Pick<Client, 'call' | 'root'>): Promise<string> {
    const waiting = this.live.get(this.current(account, provider).id);
    // It is not written to the transcript: it may be a sign-in code.
    if (waiting) { waiting.send(line.trim()); return 'sent'; }
    return this.ask(line.trim(), account, provider, client);
  }

  /** Whether a command that takes answers runs behind the open session. */
  isLive(account: string, provider: PaneProvider): boolean { return this.live.has(this.current(account, provider).id); }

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

  /** What waited to be sent when the reply was stopped; it goes back into the box. */
  private unsent = '';
  takeUnsent(): string { const t = this.unsent; this.unsent = ''; return t; }

  /** Sends what waited in a session whose reply ended before it was picked up. */
  async sendWaiting(client: Pick<Client, 'call' | 'root'>, running: readonly string[]): Promise<void> {
    for (const s of this.store.list()) {
      if (!this.store.waitingIn(s.id).length || this.busy(s.id, running) || pendingAsk(this.store, s.id) || s.handover || stateOf(this.store.transcript(s.id), false).state !== 'done') continue;
      const waiting = this.store.unwait(s.id);
      if (waiting.length) await this.send(waiting.join('\n\n'), s, client);
    }
  }

  /** Starts a request in a session's own process. */
  private async send(request: string, session: PaneSession, client: Pick<Client, 'call' | 'root'>): Promise<string> {
    const job = `agent:${session.id}`;
    const status = await client.call<{ entries: { name: string; state: string }[] }>('status');
    // What is typed while it answers waits its turn, and goes by itself when the reply ends.
    if (this.starting.has(session.id) || status.entries.some((e) => e.name === job && e.state === 'running')) { this.store.wait(session.id, request); return ''; }
    request = [...this.store.unwait(session.id), request].join('\n\n');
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
        return `${PANE_HELP}\nHere: /clear  /resume [n]  /delete [n]  /model [name]  /kind [kind]  /mode [mode]  /handover <agent> [task]  /switch <account>  /copy  /usage  /status  /permissions  /review  /login  /logout\n${provider}: ${VENDOR_COMMANDS[provider].join('  ')}`;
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
        this.store.save(changed(session, { model: args[0] }));
        if (args[0] === 'auto') return `${session.id}: each request uses the model your list names for its kind of work (onecrew models)`;
        if (args[0] === 'default') return `${session.id} stays on the account's default model until /model auto`;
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
        this.store.save(changed(session, { mode: args[0] }));
        return `${session.id}: ${args[0] === 'ask' ? 'a task that suits another agent waits for your yes' : args[0] === 'auto' ? 'a task that suits another agent is handed over and its result comes back' : 'every task stays on this agent and its model'}`;
      }
      case '/copy': { const reply = this.lastReply(session.id); if (!reply) return 'there is no reply to copy yet'; this.copying = reply; return ''; }
      case '/switch': { const r = this.moveTo(session, args[0] ?? ''); if (r.to) this.moved = r.to; return r.said; }
      case '/handover': return this.handOver(session, args, client);
      case '/effort': case '/thinking': {
        if (provider === 'gemini') return 'gemini has no thinking setting that can be set from here';
        if (!['low', 'medium', 'high', 'default'].includes(args[0] ?? '')) return `thinking: ${session.effort ?? 'default'}   (change: /thinking low|medium|high|default)`;
        this.store.save(changed(session, { effort: args[0]! }));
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
