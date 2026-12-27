/**
 * The deck: one bordered panel per started service, redrawn as things change, with a prompt at the bottom. Everything
 * shown comes from the engine, so the projects keep running when the screen is closed.
 */
import { hasScopes, scopeView } from '../core/company/scopes.ts';
import { COMPANY_SECTIONS, GIT_SECTIONS, QUALITY_SECTIONS, RELEASE_SECTIONS, ROLE_SECTIONS, SETTINGS_SECTIONS, VERDICT, WORK_SECTIONS, reportRows, verdictRows, overviewRows as sectionOverview, type Answer } from './reportview.ts';
import { chipStrip } from './strip.ts';
import { atScreen, PLACE_IDS, placeOf, PLACES, type Part, type Place as ProductPlace, type PlaceId } from '../core/places.ts';
import { whereHere } from '../core/hub/where.ts';
import { menuRows as placeRows, menuWidth, placeBar, type MenuBadge } from './menu.ts';
import { finderRows, findItems, type Findable } from './finder.ts';
import { execFile } from 'node:child_process';
import { appendFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataHome } from '../core/paths.ts';
import { isSetUp } from '../core/workspace.ts';
import { BRANCH_RECHECK_MS, rulesFile } from '../core/agentpane/rules.ts';
import { ruleViews } from '../core/agentpane/rules-cli.ts';
import { contextRows } from './contextview.ts';
import { levelColor } from './loglevel.ts';
import { accountLoads, changedFiles, type AccountLoad } from '../core/agentpane/loaded.ts';
import type { ReportRow } from './reportview.ts';
import { emitKeypressEvents } from 'node:readline';
import type { Client } from '../core/daemon/client.ts';
import type { EntryView, ProjectView, StatusView } from '../core/protocol.ts';
import { coloring, displayWidth, paint } from './ansi.ts';
import type { Color } from './ansi.ts';
import { age, cell, colorOf, stateText } from './format.ts';
import { frameDiff, LineEditor } from './editor.ts';
import { findInView, moveView, openView, showView, type LogView, shiftView } from './logview.ts';
import { expandLine, setWrapping, wrapTail, wrapWords, wrapping, plain } from './wrap.ts';
import { completePath } from './paths.ts';
import { homeRows, type HomeView, type InboxLine, type Overview } from './home.ts';
import { inbox as openItems, RoleStore } from '../core/roles/store.ts';
import { myDay, openFor, type DayAnswer } from '../core/company/day.ts';
import { clockLabel, headerRow, HEADER_ROWS, labelAt, SEARCH_LABEL, themeLabel, updateLabel, webLinkAt, type HeaderRow } from './header.ts';
import { newest } from '../core/update/releases.ts';
import { discoverServices, type ServiceDef } from '../core/services/discover.ts';
import { servicePanel, type ServicePanel } from '../core/services/panel.ts';
import { linesOf } from '../core/services/streams.ts';
import { PROJECT_SIDE, projectSide, services, servicesInside, SIDE_FROM, type Inside, type SideRow } from './project-side.ts';
import { fileMenu } from '../core/agentpane/files.ts';
import { ACTIVATION_NOTE, injectedInterrupt, isActivation } from './activation.ts';
import { nextTheme, readTheme, saveTheme, themeOff, themeOn, THEMES } from './theme.ts';
import { ensureShellDeps, loadShellDeps, ShellPane } from '../core/shell/pty.ts';
import type { ViewRow } from './table.ts';
import { BESIDE_FROM, chosen as pickedOf, drawListing, found as foundIn, keysNow, type Choice, type KeyAction, type Listing } from './listing.ts';
import { assistantsListing, changesListing, decisionsListing, jobsListing, peopleListing, projectsListing, pullsListing, settingsListing, spendingListing, tasksListing } from './listings.ts';
import { employees } from '../core/company/people.ts';
import { departments } from '../core/company/departments.ts';
import { effective, list as decisionList } from '../core/company/decisions.ts';
import { roleRows, roleRuns, roleSpend } from '../core/roles/service.ts';
import { AgentPane, accountLines, accountName, accountStrip, CONTEXT, connectCommand, HISTORY, INPUT_ROWS, inputBox, inputFrame, inputLines, menuRows, pickAccount, preferred, type InputBox, openVendorWindow, lockedChip, OVERVIEW, boxLine, slashMenu, VALUED, type Account, type PaneRow, type Strip } from '../core/agentpane/pane.ts';
import { CARD_ANSWERS, type CardButton, type CardKey } from '../core/agentpane/card.ts';
import { overviewRows, type OverviewRow } from '../core/agentpane/overview.ts';
import { addChoices, choiceLines, connectedAccounts, foundSignIns, HERE_LINES, openSignIn, pickChoice } from '../core/agentpane/connect.ts';
import { identify, withKnown } from '../core/agentpane/identity.ts';
import { listOutside } from '../core/agentpane/external.ts';
import { commandRows, countUse, lastOffset, readUsage, type HelpScope } from './commands-tab.ts';
import { commandList } from './commands.ts';
import type { PaneProvider } from '../core/agentpane/adapters.ts';
import type { Span } from '../core/agentpane/inline.ts';
import { replyFilter } from './sixel.ts';
import { areaAt, around, columns, placeIn, reversed, selectedText, span, type Area, type Point } from './select.ts';
import { copySelection } from './clipboard.ts';
import { suggestCommands, type Suggestion } from '../core/toolchain.ts';
import { enableWindowsMouse } from './winmouse.ts';
import { fixLine, hintsFor } from './hints.ts';
import { footerLine } from './footer.ts';
import { arrange, moved, readOrder, saveOrder, type Place, type TabOrder } from './tab-order.ts';
import { tellGuard, TIDIED } from './guard.ts';
import { inputGuard, MOUSE_OFF, MOUSE_ON, mouseReader, mouseStart, tabKey, type Tab } from './tabs.ts';
import { bare, insideText } from './commands.ts';
import { ago, findChats, type Chat } from '../core/agentpane/history.ts';
import { gitSectionRows, type GitSection } from './gitview.ts';
import type { WorkLine } from './workview.ts';
import { jobsViewRows, runsViewRows, templateGroups, templatesViewRows } from './jobsview.ts';
import { NAV_EDGE, navWidth, sideNav, type NavItem } from './side-nav.ts';
import { shouldFollow } from './runs-follow.ts';
import { kpiOf, overview as automationOverview, type JobsKpi } from '../core/schedule/overview.ts';
import { buttons, summary, type Hit } from './table.ts';
import type { GitData } from './gitview.ts';
import type { BranchInfo, GitStatus } from '../core/git/git.ts';
import { agentSummary } from '../core/agentops/summary.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { ollamaHost, ollamaState, type OllamaState } from '../core/agents/ollama.ts';

type Seg = { t: string; c: Color; ansi?: string };
type Row = Seg[];

export interface DashIO {
  /** The person's own working day; read from the company server or this workspace when not given. */
  day?: () => Promise<DayAnswer | undefined>;
  /** Command names, for Tab completion. */
  commands?: string[];
  /** The prompt of the session, which names the active project. */
  prompt?: () => string;
  /** The agents to show tabs for. Found on this computer unless a test gives them. */
  agents?: { id: string; provider: string }[];
  /** The local Ollama server, read once per agents look; a test gives it. */
  ollama?: () => Promise<OllamaState | null>;
  /** Called once the first screen is about to be drawn, so a loading screen can get out of the way. */
  ready?: () => void;
  /** Told which project's tab is open, or null for all. */
  onFocus?: (project: string | null) => void;
  /** The project the session acts on, so that `use web` typed here opens web's tab. */
  active?: () => string | null;
  /** Runs a command line; output lines land in the message area. `ask` lets the command ask a question. */
  run: (line: string, out: (text: string) => void, ask: (q: string) => Promise<string>) => Promise<'quit' | void>;
  /** Set by runDash: leaves the alternate screen, runs the body attached to the real terminal, then repaints. */
  suspend?: (body: () => Promise<void>) => Promise<void>;
}

/** The Git tab's id. A project cannot be named this, so it never clashes with one. */
export const GIT_TAB = '+git';
/** The tab that groups the projects with something happening, and the searchable list of commands. */
export const PROJECTS_TAB = '+projects';
export const HELP_TAB = '+help';
/** Settings' first screen: the workspace settings and the accounts, beside Help. */
export const SETTINGS_TAB = '+settings';
export const WORK_TAB = '+work';
export const QUALITY_TAB = '+quality';
export const ROLES_TAB = '+roles';
export const COMPANY_TAB = '+company';
export const RELEASE_TAB = '+release';

/** The parts of Projects and Inbox and Agents are drawn by themselves; these screens show commands' answers. */
const DRAWN = ['', PROJECTS_TAB, 'agents'];

/** The sub-tabs after Overview of the tabs that have them; Projects and Agents draw their own. */
/** Run when the Agents overview opens: the runs themselves, how they went, and what was approved. */
const AGENT_REPORTS = ['runs', 'reliability', 'risk log', 'schedule history 5'];
const REPORT_TITLE: Record<string, string> = { runs: 'Agent runs: what is running and what state each is in; runs show <run> reads one in full', reliability: 'Reliability of agent runs', 'risk log': 'Approvals and refusals', 'schedule history 5': 'Automations: the latest runs (schedule history --show <n> for one in full)' };

/** The Git sub-tabs drawn from the repository itself rather than from a command's printed answer. */
const GIT_VIEWS: Record<string, GitSection> = { 'git diff': 'changes', 'git log 30': 'history', 'git branches': 'branches', 'pr list': 'pulls' };

const sectionsOf = (tab: string | null) => (tab === WORK_TAB ? WORK_SECTIONS : tab === GIT_TAB ? GIT_SECTIONS : tab === QUALITY_TAB ? QUALITY_SECTIONS : tab === ROLES_TAB ? ROLE_SECTIONS : tab === SETTINGS_TAB ? SETTINGS_SECTIONS : tab === COMPANY_TAB ? COMPANY_SECTIONS : tab === RELEASE_TAB ? RELEASE_SECTIONS : null);

interface Said { line: string; lines: string[]; state: 'running' | 'finished' | 'failed'; since: number }

/** What asks this program to end: the window closing, Ctrl+Break, or a stop from the system. */
const ENDING: readonly NodeJS.Signals[] = process.platform === 'win32' ? ['SIGBREAK', 'SIGHUP'] : ['SIGTERM', 'SIGHUP'];

export async function runDash(client: Client, io: DashIO): Promise<'quit' | 'leave' | 'relaunch'> {
  const stdin = process.stdin;
  const openedAt = Date.now();
  let theme = readTheme();
  const stdout = process.stdout;
  // A command that needs the real terminal (an attached agent, `open`) leaves the deck, runs, and comes back.
  io.suspend = async (body) => {
    // The program gets the keyboard and the screen to itself: the deck neither reads keys nor paints until it ends.
    suspended = true;
    stdin.off('keypress', keys.take);
    keys.flush();
    // Before raw input ends: Windows passes a change of the mouse on only while it is on.
    stdout.write(themeOff(theme) + MOUSE_OFF + '\u001b[?2004l\u001b[?7h\u001b[?1049l');
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
    try { await body(); }
    finally {
      if (stdin.isTTY) stdin.setRawMode(true);
      stdin.resume();
      stdin.on('keypress', keys.take);
      suspended = false;
      stdout.write('\u001b[?1049h\u001b[?7l\u001b[?2004h' + themeOn(theme) + '\u001b[2J');
      startMouse();
      painted = null;
      dirty = true;
    }
  };
  let suspended = false;
  /** Shown inside a page of the web app, which has the menu and the header itself: only commands and their answers are drawn. */
  const embedded = process.env.ONECREW_EMBEDDED === '1';
  /** The screen row above the page, 1 based; the page starts on the row after the next. */
  let barRow = embedded ? -1 : HEADER_ROWS - 1;
  /** The columns the menu takes and those left to the page, as last drawn. */
  let menuCols = 0;
  let pageCols = 100;
  const measure = () => { const all = Math.max(40, (stdout.columns ?? 100) - 1); menuCols = embedded ? 0 : menuWidth(all); pageCols = all - menuCols; if (!embedded) barRow = menuCols ? HEADER_ROWS - 1 : HEADER_ROWS; return all; };
  measure();
  /** The place each row of the menu stands for, by screen row. */
  let menuHits = new Map<number, PlaceId>();
  /** The places on the row above a narrow screen's page. */
  let placeHits: { id: PlaceId; from: number; to: number }[] = [];
  let searchLink: ReturnType<typeof webLinkAt> = null;
  /** The open search: what it can find, what is typed and which match is chosen. */
  let finder: { items: Findable[]; typed: string; at: number } | null = null;
  let finderHits = new Map<number, number>();
  let webLink: ReturnType<typeof webLinkAt> = null;
  let themeLink: ReturnType<typeof webLinkAt> = null;
  let updateLink: ReturnType<typeof webLinkAt> = null;
  /** The person's own day, for the clock button and Home; read again each minute and after a command that changes it. */
  let day: DayAnswer | undefined, dayAt = 0;
  let clockLink: ReturnType<typeof webLinkAt> = null;
  const clockNow = (): string | undefined => (day && 'day' in day ? clockLabel(day.day.since ? openFor(day.day) : undefined) : undefined);
  const readDay = (): void => {
    dayAt = Date.now();
    void (io.day ?? (() => myDay(client.root ?? '.')))().then((d) => { day = d; dirty = true; }, (err: Error) => { day = { problem: err.message }; dirty = true; });
  };
  let updateTo: string | undefined;
  let wantMouse = process.env.ONECREW_MOUSE !== '0';
  const swallowReply = replyFilter();
  /** The screen as plain text, for selecting from; and the selection being dragged. */
  let plainRows: string[] = [];
  /** Which project each Home screen row (1 based) belongs to, as drawn last. */
  let rowProjects = new Map<number, string>();
  let nextWork: { id: string; title: string } | null = null;
  let overview: Overview = {};
  let gitData: GitData | null | undefined;
  /** The project the Git tab is scoped to; empty is the workspace repository. */
  let gitScope = '';
  /** The tabs inside the open tab, listed down its left: what they are, as last drawn, and the item on each screen row. */
  let nested: { key: string; items: NavItem[]; open: string; width: number; rows: Map<number, string>; choose: (id: string) => void } | null = null;
  /** How far that list is scrolled, and the open item it last brought into view. */
  let navAt = { key: '', open: '', top: 0 };
  /** Lays the list out from screen row `first`; the caller puts the cells before its own rows. */
  const nest = (key: string, items: NavItem[], open: string, w: number, height: number, first: number, choose: (id: string) => void): Row[] => {
    const width = navWidth(w), moved_ = navAt.key !== key || navAt.open !== open;
    const drawn = sideNav(items, open, height, width, navAt.key === key ? navAt.top : 0, moved_);
    navAt = { key, open, top: drawn.top };
    nested = { key, items, open, width, rows: new Map(drawn.cells.flatMap((c, i): [number, string][] => (c.id === undefined ? [] : [[first + i, c.id]]))), choose };
    return drawn.cells.map((c): Row => [{ t: c.t, c: c.c }, { t: NAV_EDGE, c: 'darkgray' }]);
  };
  let section: HomeView = 'overview';
  /** The sub-tabs on show under Projects, Audit or Reports. */
  let subHits: { id: string; from: number; to: number }[] = [];
  /** The sub-tab open on Audit and on Reports; empty is the overview. */
  const picked_ = new Map<string, string>();
  /** The command whose answer a screen shows: the one opened there, else its first part's. */
  const openOn = (tab: string): string => picked_.get(tab) ?? atScreen(tab)?.part.section ?? '';
  /** The part each place was left on, so its menu entry goes back to it. */
  const leftOn = new Map<PlaceId, Part>();
  /** The part of the screen the selection is in; `talk` is the conversation, whose text goes on past the screen. */
  let area: { talk: boolean; at: Area } | null = null;
  /** Where the conversation's rows are on screen, without what is drawn over their foot. */
  let talkRows: { first: number; count: number } | null = null;
  /** Scrolls while the mouse is held past the edge of the conversation. */
  let pulling: NodeJS.Timeout | undefined;
  let anchor: Point | null = null;
  let presses = { count: 0, x: 0, y: 0, at: 0 };
  let end_: Point | null = null;
  /** Coding agents signed in on this computer, registered or found. Read only: nothing is recorded by looking. */
  let accounts: Account[] = [];
  /** The local Ollama server, read once per agents look: its models belong on the agent surfaces. */
  let local: OllamaState | null = null;
  const pane = new AgentPane(client.root ?? '.');
  /** The account the Agents tab shows; until one is opened, the default, the one used last, or the first. */
  let agentAccount: string | null = null;
  /** Whether the Agents tab shows what was tracked for all accounts, in place of one account's sessions. */
  let usageView = false;
  /** Whether it shows the shared context of the repository. */
  let contextView = false;
  /** Whether it lists every chat, whatever the account. */
  let historyView = false;
  let historyAt = 0;
  let historyClicks = new Map<number, Chat>();
  const ops = new AgentOpsStore();
  const mainAccount = (): Account | undefined => preferred(accounts, ops.settings().defaultAccount, pane.lastAccount);
  /** The account open on the Agents tab, or the one it would open. */
  const openAccount = (): Account | undefined => accounts.find((a) => a.id === agentAccount) ?? mainAccount();
  let contextClicks = new Map<number, string>();
  /** What the Context tab shows, gathered by refresh: drawing only lays it out. */
  let contextData: { loads: AccountLoad[]; changes: string } | null = null;
  let contextDrawn: { key: string; rows: ReturnType<typeof contextRows> } | null = null;
  let usageRows: OverviewRow[] | null = null;
  const agentTab = (): { provider: PaneProvider; account: string } | null => {
    if (focus !== 'agents' || usageView || contextView || historyView) return null;
    const a = openAccount();
    return a ? { provider: a.provider as PaneProvider, account: a.id } : null;
  };
  /** What a click on each row of the agent screen lands on, by the pane it is in. */
  let paneRows = new Map<number, PaneRow>();
  let paneCols = { nav: 0, talk: 0, info: 0 };
  /** Where the buttons of the approval card are, from the page's edge; null while no question is on screen. */
  let cardHits: { row: number; buttons: CardButton[] } | null = null;
  const paneAt = (x: number): 'nav' | 'talk' | 'info' => (paneCols.nav && x <= paneCols.nav + 1 ? 'nav' : paneCols.info && x > pageCols - paneCols.info - 1 ? 'info' : 'talk');
  /** The command chosen in the / menu. */
  let menuAt = 0;
  /** How many lines the open conversation is scrolled back from its end. */
  let paneBack = 0;
  let inputColumn = 5, inputRow = 0;
  let accountHits: { id: string; from: number; to: number }[] = [];
  const showAccount = (id: string) => { usageView = id === OVERVIEW; contextView = id === CONTEXT; historyView = id === HISTORY; historyAt = 0; if (!lockedChip(id)) { agentAccount = id; pane.useAccount(id); } if (usageView) usageRows = null; contextDrawn = null; painted = null; dirty = true; if (contextView) void refresh(); if (usageView) { void refresh(); for (const c of AGENT_REPORTS) void runSection(c); } };
  const switchAccount = (by: number) => { if (!accounts.length) return; const ids = agentRow(); const at = ids.indexOf(usageView ? OVERVIEW : contextView ? CONTEXT : historyView ? HISTORY : openAccount()!.id); showAccount(ids[(at + by + ids.length) % ids.length]!); };
  if (process.env.ONECREW_AGENTS !== 'none' && !io.agents) pane.finder = listOutside;
  let order: TabOrder = {};
  let orderProblem = '';
  try { order = readOrder(); } catch (err) { orderProblem = `the saved tab order could not be read: ${(err as Error).message}`; }
  /** A tab held with the button down: where it was pressed, and which tab of its row is under a point. */
  let dragging: { row: string; id: string; x: number; y: number; at: (x: number, y: number) => string | undefined } | null = null;
  const agentRow = (): string[] => accountStrip(accounts, OVERVIEW, 0, undefined, order.agents).hits.map((h) => h.id).filter((id) => id !== '+add');
  /** The tabs of a row that can be moved, in the order they are shown. */
  const movable = (row: string): string[] => {
    if (row === 'projects') return projectTabs().map((t) => t.id);
    if (row === 'agents') return agentRow().filter((id) => !lockedChip(id));
    return defsOf(row.slice(9)).map((d) => d.name);
  };
  const keepOrder = (next: TabOrder, said: string[] = []) => {
    order = next;
    message = said;
    try { saveOrder(order); } catch (err) { message = [`the tab order could not be saved: ${(err as Error).message}`]; }
    painted = null;
    dirty = true;
  };
  const reorder = (row: string, id: string, to: Place): boolean => {
    const next = moved(movable(row), id, to, order[row]);
    if (next) keepOrder({ ...order, [row]: next });
    return Boolean(next);
  };
  /** Dropped on a locked tab at the start of a row it goes first; on a button at the end, last. */
  const drop = (held: NonNullable<typeof dragging>, x: number, y: number) => {
    if (x === held.x && y === held.y) return;
    const over = held.at(x, y);
    if (over === undefined || over === held.id) return;
    const at = movable(held.row).indexOf(over);
    reorder(held.row, held.id, at >= 0 ? at + 1 : over === '' || over === OVERVIEW || over === CONTEXT || over === HISTORY ? 'first' : 'last');
  };
  /** `tab move <name> <place>`: a project, an account or a service; the menu and the parts of a place stay. */
  const moveTab = (words: string[]) => {
    const where = words.at(-1)?.toLowerCase() ?? '';
    const wanted = words.slice(0, -1).join(' ').toLowerCase();
    const place: Place | null = where === 'left' || where === 'right' || where === 'first' || where === 'last' ? where : /^[1-9]\d*$/.test(where) ? Number(where) : null;
    if (!wanted || place === null) { message = ['usage: tab move <name> left|right|first|last|<position>']; return; }
    const rows = [
      ...(focus === 'agents' ? ['agents'] : []),
      ...(isProject(focus) || (!focus && section === 'projects') ? ['projects'] : []),
      ...(isProject(focus) ? [`services:${focus}`] : []),
    ];
    for (const row of rows) {
      const id = movable(row).find((x) => x.toLowerCase() === wanted);
      if (id === undefined) continue;
      message = [];
      if (!reorder(row, id, place)) message = [`${wanted} is already there`];
      return;
    }
    const locked = [...PLACES.flatMap((p) => [p.title, ...p.parts.map((x) => x.title)]), 'home', 'git', 'quality', 'roles', 'help', 'overview', 'context', 'history'].some((n) => n.toLowerCase() === wanted);
    message = [locked ? `${wanted} is locked in place: the menu is the same everywhere` : `no project, account or service '${wanted}' on show`];
  };
  const lookForAgents = async () => {
    if (io.agents) { accounts = io.agents; dirty = true; return; }
    // `none` leaves the agents of this computer out: for a screen that should not show them, and for tests.
    if (process.env.ONECREW_AGENTS === 'none') return;
    const found = connectedAccounts(ops);
    accounts = withKnown(found);
    dirty = true;
    // Who each is signed in as takes its program a moment to say.
    accounts = await identify(found);
    dirty = true;
    // The local model server is looked for at the same time; nothing is recorded by looking.
    local = await (io.ollama?.() ?? ollamaState(fetch, ollamaHost(process.env, client.root ?? null)));
    dirty = true;
  };
  /** The account tabs as two rows: the open one filled in, with the heavy part of the line under it. */
  /** When a sub-tab has more rows than fit, the line under its tabs says which are on show, at its right end. */
  const showWhere = (s: Strip, total: number, rows: number, width: number): void => {
    if (total <= rows) return;
    const at = ` ${viewTop + 1}–${Math.min(total, viewTop + rows)} of ${total} · ↑↓ PgUp PgDn `;
    const from = width - at.length - 1;
    if (from > s.active.to) s.under = `${s.under.slice(0, from)}${at}${s.under.slice(from + at.length)}`;
  };
  const stripRows = (s: Strip): Row[] => {
    // The same look as the top bar: only the open tab's name is in green.
    const [a, b] = [s.active.from - 1, s.active.to];
    const text: Row = b <= a ? [{ t: s.text, c: 'gray' }] : [{ t: s.text.slice(0, a), c: 'gray' }, { t: s.text.slice(a, b), c: 'green' }, { t: s.text.slice(b), c: 'gray' }];
    return [text, [{ t: s.under, c: 'darkgray' }]];
  };
  /** The conversation as a place to select in: all of it, not only the rows on screen. */
  const talkArea = (): Area | null => (pane.talk && talkRows ? { x: paneCols.nav ? paneCols.nav + 4 : 1, y: talkRows.first, cols: paneCols.talk, rows: talkRows.count, top: pane.talk.top, text: pane.talk.rows } : null);
  const areaNow = (): Area | null => (area?.talk ? talkArea() : area?.at ?? null);
  const unselect = () => { anchor = null; end_ = null; area = null; clearInterval(pulling); pulling = undefined; };
  const select = (click: { button: number; x: number; y: number; release: boolean }) => {
    // The brand and the tab bar are not text to select: a selection stays below them.
    const at = { x: click.x, y: Math.max(barRow + 2, click.y) };
    if (!click.release && click.button === 0) {
      if (click.y <= barRow + 1) return;
      const again = presses.x === at.x && presses.y === at.y && Date.now() - presses.at < 500;
      presses = { count: again ? presses.count + 1 : 1, x: at.x, y: at.y, at: Date.now() };
      unselect();
      const talk = talkArea(), inTalk = talk !== null && at.y >= talk.y && at.y < talk.y + talk.rows && at.x >= talk.x - 1 && at.x < talk.x + talk.cols;
      area = inTalk ? { talk: true, at: talk } : { talk: false, at: areaAt(plainRows, at) };
      const from = placeIn(area.at, at);
      const picked = presses.count > 1 ? around(area.at.text, from, presses.count === 2 ? 'word' : 'line') : null;
      anchor = picked ? picked[0] : from;
      end_ = picked ? picked[1] : null;
      dirty = true;
      return;
    }
    const within = areaNow();
    if (!within) { if (click.release) unselect(); return; }
    if (!click.release && click.button === 32 && anchor) {
      end_ = placeIn(within, at);
      // Held past the edge, the conversation comes along.
      const by = !area!.talk ? 0 : click.y < within.y ? 2 : click.y >= within.y + within.rows ? -2 : 0;
      clearInterval(pulling);
      pulling = undefined;
      if (by) {
        pulling = setInterval(() => {
          const was = paneBack;
          paneBack = Math.max(0, Math.min(pane.mostBack, paneBack + by));
          const now = talkArea();
          if (paneBack === was || !now || !anchor) { clearInterval(pulling); pulling = undefined; return; }
          // The rows move on the next painting; the end of the selection goes with them.
          end_ = { x: by > 0 ? 1 : now.cols, y: Math.max(1, Math.min(now.text.length, (by > 0 ? now.top + 1 : now.top + now.rows) - (paneBack - was))) };
          dirty = true;
        }, 60);
        pulling.unref();
      }
      dirty = true;
      return;
    }
    if (!click.release || !anchor) return;
    clearInterval(pulling);
    pulling = undefined;
    const end = end_ ?? anchor;
    const text = end.x !== anchor.x || end.y !== anchor.y ? selectedText(within.text, anchor, end) : '';
    // A word or a line stays marked until Esc or the next click, so it can be seen.
    if (presses.count < 2) unselect();
    dirty = true;
    // A click that did not drag, on a project's line on Home, opens that project.
    const project = !text && !focus ? rowProjects.get(at.y) : undefined;
    if (project) { if (project.startsWith('+')) { const p = PLACES.flatMap((x) => x.parts).find((x) => `+${x.id}` === project); if (p) openPart(p); } else show(project); return; }
    if (!text) return;
    copySelection(text, (sequence) => stdout.write(sequence)).then(() => { message = [`copied ${text.length} character(s) to the clipboard`]; }, (err: Error) => { message = [err.message]; }).finally(() => { painted = null; dirty = true; });
  };
  let gone = false;
  /** Starts mouse reporting, where the terminal can deliver it. Only then is its own text selection given up. */
  const startMouse = () => {
    if (!wantMouse) return;
    if (process.platform !== 'win32') { stdout.write(mouseStart()); return; }
    if (!stdin.isTTY) return;
    void enableWindowsMouse().then((ok) => {
      if (gone || suspended || !wantMouse) return;
      if (ok) stdout.write(MOUSE_ON);
      else { message = ['clicking is not available in this terminal; use <project> or tab <name>']; dirty = true; }
    });
  };
  const mouse = mouseReader();
  // Whatever ends the process, the terminal must not be left reporting the mouse.
  const restore = () => { process.exitCode = TIDIED; stdout.write(themeOff(theme) + MOUSE_OFF + '\u001b[?2004l\u001b[?7h\u001b[?25h\u001b[?1049l'); };
  /** Interactive shells by tab id (`$` and the project, or `$` alone for the workspace). */
  const consoles = new Map<string, ShellPane>();
  const consoleSize = (): [number, number] => [pageCols, Math.max(4, Math.max(12, (stdout.rows ?? 30) - 1) - barRow - 2)];
  const openShell = async (name: string | undefined) => {
    const project = name ? status?.projects.find((p) => p.name === name) : status?.projects.find((p) => p.name === focus);
    if (name && !project) { message = [`no project '${name}'`]; dirty = true; return; }
    const id = `$${project?.name ?? ''}`;
    if (!consoles.has(id)) {
      const deps = await ensureShellDeps((line) => { message = [...message, line].slice(-9); dirty = true; });
      if (!deps) return;
      consoles.set(id, new ShellPane(deps, project?.dir ?? client.root ?? process.cwd(), ...consoleSize(), () => { dirty = true; }));
    }
    message = [];
    show(id);
  };

  /** Changes the colours now and remembers the choice. */
  const switchTheme = (word?: string) => {
    const wanted = nextTheme(theme, word);
    if (!wanted) { message = [`theme is one of: ${THEMES.join(', ')}`]; dirty = true; return; }
    stdout.write(themeOff(theme) + themeOn(wanted));
    theme = wanted;
    saveTheme(theme);
    message = [`theme: ${theme}${theme === 'system' ? " (the terminal's own colours)" : ''}`];
    painted = null;
    dirty = true;
  };

  /** Where the person is: a place and the part of it that is open; none while the list of commands is. */
  const hereNow = (): { place: ProductPlace; part: Part } | undefined => {
    if (!focus) return atScreen(section === 'projects' ? PROJECTS_TAB : '');
    if (focus === HELP_TAB) return undefined;
    if (isProject(focus) || focus.startsWith('$')) return atScreen(PROJECTS_TAB);
    return atScreen(focus, sectionsOf(focus) ? openOn(focus) : '');
  };
  const openPart = (part: Part) => {
    if (DRAWN.includes(part.screen!)) { show(part.screen!); return; }
    picked_.set(part.screen!, part.section ?? '');
    show(part.screen!);
  };
  /** Opens a place on the part it was left on. */
  const goPlace = (id: PlaceId) => openPart(leftOn.get(id) ?? placeOf(id).parts[0]!);
  /** What waits in each place, for the menu. */
  const badges = (): Partial<Record<PlaceId, MenuBadge>> => {
    const out: Partial<Record<PlaceId, MenuBadge>> = {};
    const asks = pane.waitingFor().length;
    if (inboxError) out.inbox = { text: '!', color: 'red' };
    else if (inboxItems.length + asks) out.inbox = { text: String(inboxItems.length + asks), color: 'yellow' };
    if (asks) out.agents = { text: '?', color: 'yellow' };
    else if (status?.entries.some((e) => e.state === 'running' && e.name.startsWith('agent:'))) out.agents = { text: '●', color: 'green' };
    const live = projectTabs();
    const broken = live.filter((t) => t.badge === '✗').length;
    const running = live.filter((t) => t.badge === '●').length;
    if (broken || running) out.projects = { text: [running ? `●${running}` : '', broken ? `✗${broken}` : ''].filter(Boolean).join(' '), color: broken ? 'red' : 'green' };
    if (status?.git?.total) out.code = { text: String(status.git.total), color: 'yellow' };
    return out;
  };
  /** Everything Ctrl+K finds: the places first, then what the person has here, then every command. */
  const findables = (): Findable[] => [
    ...PLACES.flatMap((p): Findable[] => [
      { kind: 'place', label: p.title, detail: p.about, open: () => goPlace(p.id) },
      ...(p.parts.length > 1 ? p.parts.map((x): Findable => ({ kind: 'place', label: `${p.title}: ${x.title}`, words: x.words, open: () => openPart(x) })) : []),
    ]),
    { kind: 'place', label: 'Agents: Context', detail: 'What every agent is told', words: 'shared notes rules', open: () => { showAccount(CONTEXT); show('agents'); } },
    { kind: 'place', label: 'Agents: History', detail: 'Every chat, with any account', words: 'chats old', open: () => { showAccount(HISTORY); show('agents'); } },
    { kind: 'place', label: 'Agents: Usage', detail: 'What every account used', words: 'limits tokens overview', open: () => { showAccount(OVERVIEW); show('agents'); } },
    { kind: 'place', label: 'Help', detail: 'Every command, searchable', words: 'keys commands', open: () => showHelp('all') },
    ...(status?.projects ?? []).map((p): Findable => { const e = status!.entries.find((x) => x.name === p.name); return { kind: 'project', label: p.name, detail: e ? stateText(e) : 'stopped', words: 'project app service', open: () => show(p.name) }; }),
    ...pane.store.list().filter((x) => pane.store.used(x)).sort((a, b) => b.at - a.at).slice(0, 40).map((x): Findable => ({ kind: 'session', label: x.title, detail: `${x.provider} · ${x.account} · ${ago(x.at, Date.now())}`, words: `${x.id} session chat`, open: () => { showAccount(x.account); show('agents'); pane.choose(x); } })),
    ...workItems().map((t): Findable => ({ kind: 'task', label: `${t.id} ${t.title}`, detail: t.status, words: 'task work item', fill: `work start ${t.id}` })),
    ...known.map((c): Findable => ({ kind: 'command', label: c.command, detail: c.description, fill: `${c.command} ` })),
  ];
  const openFinder = () => { finder = { items: findables(), typed: '', at: 0 }; painted = null; dirty = true; };
  const choose = (x: Findable | undefined) => {
    finder = null;
    painted = null;
    dirty = true;
    if (!x) return;
    if (x.open) { x.open(); return; }
    // On an agent's tab a command is marked as one, or it would be a message to the agent.
    editor.buffer = agentTab() && x.fill ? `//${x.fill}` : x.fill ?? '';
    message = ['press Enter to run it, or finish it first'];
  };
  const startedAt = (name: string): number => status?.entries.find((x) => x.name === name)?.startedAt ?? Number.MAX_SAFE_INTEGER;
  /** The tabs nested under Projects: running, failed, used with `!`, or open; as started, until they are moved. */
  const projectTabs = (): Tab[] => arrange([...(status?.projects ?? [])].sort((a, b) => startedAt(a.name) - startedAt(b.name)).flatMap((p) => {
    const e = status!.entries.find((x) => x.name === p.name);
    const failed = e?.state === 'lost' || (e?.state === 'exited' && e.exitCode !== 0);
    const used = status!.entries.some((x) => x.name === `${p.name}:sh`);
    // Once started, a project keeps its tab however the run ended, so what happened stays readable.
    if (!e && !used && p.name !== focus) return [];
    return [{ id: p.name, title: p.name, badge: e?.state === 'running' ? '●' : failed ? '✗' : '' }];
  }), (t) => t.id, order.projects);
  const isProject = (id: string | null): boolean => Boolean(id && status?.projects.some((p) => p.name === id));
  let helpScope: HelpScope = 'all';
  let helpTop = 0;
  const known = commandList();
  const knownVerbs = new Set(known.map((c) => c.command.split(' ')[0]!));
  /** `help` opens the Help tab, narrowed to the tab it was typed in. */
  const showHelp = (wanted?: string) => {
    helpScope = wanted === 'all' ? 'all' : focus === GIT_TAB || focus === RELEASE_TAB ? 'git' : focus === 'agents' ? 'agents' : focus === WORK_TAB ? 'work' : focus === QUALITY_TAB || focus === ROLES_TAB ? 'quality' : isProject(focus) || section === 'projects' ? 'project' : 'all';
    helpTop = 0;
    show(HELP_TAB);
  };
  let scrolled: LogView | null = null;
  /** The log rows of the open project's panel, as last drawn; a page of scrolling is that many. */
  let panelRows = 0;
  /** Output being scrolled back through stays in its project's panel; an answer or an expanded line takes the room. */
  const inPanel = (): boolean => Boolean(scrolled && !scrolled.answer && scrolled.name === focus);
  const logRows = () => (focus && panelRows && (!scrolled || inPanel()) ? panelRows : Math.max(1, Math.max(12, (stdout.rows ?? 30) - 1) - (barRow + 1) - 6 - (isProject(focus) ? 2 : 0)));
  const scroll = async (by: number | 'oldest' | 'follow') => {
    if (by === 'follow') { scrolled = null; }
    else if (!scrolled && !focus) { message = ['open a project tab first, then PageUp scrolls its output']; }
    else if (!scrolled) {
      if (focus && (by === 'oldest' || by < 0)) {
        const name = focus;
        const names = defsOf(name).map((d) => d.name);
        const lines = linesOf(await client.call<string[]>('logs', { name, n: 100_000 }), wanted.get(name), names);
        if (focus !== name) return;
        scrolled = openView(name, lines, logRows());
        if (by === 'oldest') scrolled.top = 0;
      }
    } else if (by === 'oldest') { scrolled = { ...scrolled, top: 0 }; }
    else { scrolled = moveView(scrolled, by, logRows()); }
    // Scrolling rewrites only the rows that differ: a full repaint redraws the logo too, which is seen as flicker.
    dirty = true;
  };
  let sought = '';
  const find = async (text: string, direction: -1 | 1) => {
    if (!focus) { message = ['open a project tab first, then find <text> searches its output']; dirty = true; return; }
    if (!text) { message = ['usage: find <text>']; dirty = true; return; }
    if (text !== sought && scrolled) scrolled = { ...scrolled, match: undefined };
    sought = text;
    if (!scrolled) await scroll(-1);
    const at = scrolled as LogView | null;
    if (!at) return;
    const found = findInView(at, text, direction, logRows());
    message = found ? [] : [`no ${direction < 0 ? 'older' : 'newer'} line holds '${text}'`];
    if (found) scrolled = found;
    painted = null;
    dirty = true;
  };
  /** The line the search stopped on, else the first one in view, else the newest: shown whole, as plain rows that copy cleanly. */
  const expand = async () => {
    if (!focus || focus.startsWith('@')) { message = ['open a project tab first, then expand shows one of its lines in full']; dirty = true; return; }
    const name = focus;
    const lines = scrolled && scrolled.name === name ? scrolled.lines : await client.call<string[]>('logs', { name, n: 100_000 });
    if (!lines.length) { message = [`${name} has printed nothing yet`]; dirty = true; return; }
    const at = scrolled && scrolled.name === name ? (scrolled.match ?? scrolled.top) : lines.length - 1;
    const text = plain(lines[at] ?? '').trim();
    const later = lines.slice(at + 1).filter((l) => plain(l).trim() === text).length;
    // A service from before this version does not know when lines arrived.
    const arrived = await client.call<number | null>('logTime', { name, text, later }).catch(() => undefined);
    scrolled = { name: `${name} (expanded)`, lines: expandLine(lines, at, Math.max(20, pageCols - 1), arrived), top: 0, newer: 0 };
    message = ['Esc closes this line; PageUp and PageDown move through it'];
    painted = null;
    dirty = true;
  };
  /** The command run with `!` in the open tab, while it runs. */
  const runningShell = () => (focus ? status?.entries.find((e) => e.name === `${focus}:sh` && e.state === 'running') : undefined);
  /** The last command typed on each tab: what it was, how it stands and what it said. It is shown on that tab only. */
  const asked = new Map<string, Said>();
  const where = (): string => focus ?? (section === 'projects' ? PROJECTS_TAB : '');
  /** Everything typed in the embedded screen, oldest first, and how many rows it is scrolled back. */
  const said: Said[] = [];
  let back = 0;
  let mostBack = 0;
  const heading = (r: Said): string => `$ ${r.line.length > 30 ? `${r.line.slice(0, 29)}…` : r.line} · ${r.state === 'running' ? `running ${Math.round((Date.now() - r.since) / 1000)}s` : r.state}`;
  /** Draws the open tab's command. A long answer, or a diff, is opened in full. */
  const present = (r: Said) => {
    if (embedded && !where()) { back = 0; message = []; dirty = true; return; }
    if (r.lines.length > (focus === 'agents' ? 1 : 9) || (r.lines.length && /^git (diff|show)[ ]?/.test(r.line))) {
      scrolled = { name: r.line, lines: [...r.lines], top: 0, newer: 0, answer: true };
      message = [`${heading(r)} · Esc closes this answer`];
      painted = null;
    } else message = [heading(r), ...r.lines];
    dirty = true;
  };
  const show = (target: string) => {
    const was = where();
    // Projects opens the first project with something happening; with none, Home's list of every project.
    let id = target;
    // The projects overview is drawn without a focused project.
    if (id === PROJECTS_TAB) { section = 'projects'; id = ''; }
    else if (!id) section = 'overview';
    openTab(id);
    if (id === 'agents' && !accounts.length && !contextView && !historyView) showAccount(OVERVIEW);
    // A question that belongs to the tab it was asked on (adding an account) ends when the person goes elsewhere, so it
    // cannot stay behind and swallow the next click as typed text.
    if (pendingAsk?.cancelOnLeave && where() !== was) { const a = pendingAsk; pendingAsk = null; a.resolve('0'); }
    // A finished command has been seen once its tab is left; a running one, or one that ended elsewhere, waits.
    if (where() !== was && asked.get(was)?.state !== 'running') asked.delete(was);
    const mine = asked.get(where());
    if (mine) present(mine);
  };
  const openTab = (id: string) => { paneBack = 0; scrolled = null; focus = id || null; editor.buffer = ''; io.onFocus?.(isProject(focus) ? focus : null); message = []; painted = null; dirty = true; if (id === GIT_TAB) { void refresh(); void readPulls(); } if (id === 'agents') void lookForAgents().catch(() => undefined); viewTop = 0; void openSections(id); };
  /** The last answer of each command the Audit and Reports tabs show. */
  const answers = new Map<string, Answer>();
  let viewTop = 0;
  /** The furthest a sub-tab can be scrolled: its rows less the rows on screen, as last drawn. */
  let viewMost = 0;
  let viewRows = new Map<number, string>();
  const runSection = async (command: string) => {
    if (answers.get(command)?.running) return;
    const lines: string[] = [];
    answers.set(command, { lines, running: true });
    dirty = true;
    const out = (text: string) => { lines.push(...insideText(text).replace(/\u001b\[[\d;]*m/g, '').split('\n')); dirty = true; };
    // A question would have nowhere to be answered, so it is declined.
    try { await io.run(command, out, async () => 'n'); } catch (err) { out(`failed: ${(err as Error).message}`); }
    answers.set(command, { lines, running: false, at: Date.now() });
    dirty = true;
  };
  /** Opens a sub-tab of Audit or Reports; one never run is run, except a slow one, which waits to be asked. */
  const openSection = (command: string) => {
    picked_.set(focus!, command);
    viewTop = 0;
    painted = null;
    dirty = true;
    const here = atScreen(focus!, command);
    if (here) leftOn.set(here.place.id, here.part);
    const found = sectionsOf(focus)?.find((x) => x.command === command);
    if (found?.auto && !answers.get(command)?.at) void runSection(command);
  };
  /** What is on show is read again each time its screen opens: one part's answer, or for a summary each of its lines. */
  const openSections = async (tab: string) => {
    const all = sectionsOf(tab);
    if (!all) return;
    const open = openOn(tab);
    const here = atScreen(tab, open);
    if (here) leftOn.set(here.place.id, here.part);
    if (open) { if (all.find((x) => x.command === open)?.auto) await runSection(open); return; }
    if (tab === QUALITY_TAB) await runSection(VERDICT);
    for (const x of summarised(tab)) if (x.auto) await runSection(x.command);
  };
  /** The lines of a screen's summary: every section, or only those its part lists. */
  const summarised = (tab: string) => { const also = atScreen(tab, '')?.part.also; return (sectionsOf(tab) ?? []).filter((x) => !also || also.includes(x.command)); };
  /** Read when the Git tab opens, not every second: it asks GitHub. */
  let pulls: GitData['pulls'];
  let issues: GitData['issues'];
  let updates: GitData['updates'];
  let updatesFirst = false;
  const readPulls = async () => {
    pulls = await client.call<GitData['pulls']>('pr.list', { state: 'open' }).then((r) => (Array.isArray(r) ? r : null)).catch(() => null);
    dirty = true;
    if (pulls === null) return;
    // Peek: the deck shows what is new without marking it seen; the tab's Mark seen button runs `pr updates`.
    const [mine, news] = await Promise.all([
      client.call<GitData['issues']>('issue.list', { state: 'open', who: 'assigned' }).then((r) => (Array.isArray(r) ? r : null)).catch(() => null),
      client.call<{ updates?: GitData['updates']; first?: boolean }>('pr.updates', { peek: true }).catch(() => null),
    ]);
    issues = mine;
    updates = Array.isArray(news?.updates) ? news.updates : null;
    updatesFirst = news?.first === true;
    dirty = true;
  };
  /** The Git tab's data for the open scope. Status and history follow the scope; branches and pull requests stay repository-wide. */
  const readGit = async () => {
    const params: { project?: string } = gitScope ? { project: gitScope } : {};
    const [st, br, commits] = await Promise.all([
      client.call<GitStatus>('git.status', params).catch(() => null),
      client.call<BranchInfo[]>('git.branches').then((r) => (Array.isArray(r) ? r : []), (): BranchInfo[] => []),
      client.call<GitData['commits']>('git.log', { n: 100, ...params }).then((r) => (Array.isArray(r) ? r : []), (): GitData['commits'] => []),
    ]);
    gitData = st && Array.isArray(st.staged) && Array.isArray(st.unstaged) && Array.isArray(st.untracked) && Array.isArray(st.conflicted)
      ? { status: st, branches: br, commits } : null;
    dirty = true;
  };
  /** Scope the Git tab to the workspace repository or a project, and read it again. */
  const scopeGit = (project: string) => {
    if (gitScope === project) return;
    gitScope = project;
    gitData = undefined;
    painted = null;
    dirty = true;
    void readGit();
  };
  /** The work map's open items, the next one first. */
  const workItems = (): WorkLine[] => {
    const all: WorkLine[] = overview.tasks ?? [];
    return [...(nextWork ? [all.find((t) => t.id === nextWork!.id) ?? { ...nextWork, status: 'next' }] : []), ...all.filter((t) => t.id !== nextWork?.id)];
  };
  /** What is chosen on each screen that lists things, kept while the deck is open. */
  const choices = new Map<string, Choice>();
  /** The list on screen, as last drawn; the keys act on what is seen. */
  let listed: { l: Listing; c: Choice } | null = null;
  const readOnce = new Map<string, { at: number; l: Listing | null }>();
  const diffs = new Map<string, { at: number; lines?: string[] }>();
  const config: { at: number; all?: Record<string, unknown> } = { at: 0 };
  /** The lines of a changed file, asked of Git in the background and again after ten seconds. */
  const diffLines = (path: string, kind: 'staged' | 'changed' | 'new'): string[] | undefined => {
    const id = `${kind}:${path}`;
    const hit = diffs.get(id);
    if (!hit || Date.now() - hit.at > 10_000) {
      diffs.set(id, { ...hit, at: Date.now() });
      const cwd = client.root ?? '.';
      const got = (lines: string[]) => { diffs.set(id, { at: Date.now(), lines: lines.slice(0, 500).map((l) => l.replace(/\t/g, '  ').replace(/[\u0000-\u001f\u007f]/g, '')) }); dirty = true; };
      if (kind === 'new') void readFile(join(cwd, path), 'utf8').then((s) => got(s.includes('\u0000') ? ['A file that is not text.'] : s.split('\n')), () => got(['A folder, or a file that cannot be read.']));
      else execFile('git', ['diff', '--no-color', '--no-ext-diff', ...(kind === 'staged' ? ['--cached'] : []), '--', path], { cwd, encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => got(err ? [`Git did not answer: ${err.message.split('\n')[0]}`] : out.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l))));
    }
    return hit?.lines;
  };
  /** The screens that list things, in one layout. Null where a screen is an answer in words, or its records cannot be read. */
  const listingOf = (screen: string, open: string): Listing | null => {
    const root = client.root ?? '.';
    // Records on disk are read at most once a second: a screen is drawn far more often than they change.
    const read = (make: () => Listing | null): Listing | null => {
      const id = `${screen} ${open}`, hit = readOnce.get(id);
      if (hit && Date.now() - hit.at < 1000) return hit.l;
      let l: Listing | null = null;
      try { l = make(); } catch { /* the command's own answer is shown, and says what is wrong */ }
      readOnce.set(id, { at: Date.now(), l });
      return l;
    };
    if (screen === PROJECTS_TAB) return status ? projectsListing(status, tasks) : null;
    if (open === 'work list') return tasksListing(workItems());
    if (screen === GIT_TAB && open === '' && gitData) return changesListing(gitData, diffLines);
    if (open === 'pr list' && Array.isArray(pulls)) return gitData ? pullsListing({ ...gitData, pulls, issues, updates, updatesFirst }) : null;
    if (open === 'schedule list') return read(() => jobsListing(automationOverview(root, undefined, Date.now())));
    if (open === 'company people list') return read(() => peopleListing(employees(root), departments(root)));
    if (open === 'company decision list') return read(() => decisionsListing(decisionList(root).map((d) => ({ ...d, state: effective(root, d) }))));
    if (open === 'role spend') return read(() => spendingListing(roleSpend({ root }), roleRuns({ root }), (n) => roleRows({ root }).roles.find((r) => r.name === n)?.title ?? n));
    if (open === 'config list') {
      if (Date.now() - config.at > 3000) {
        config.at = Date.now();
        void client.call<Record<string, unknown>>('config', { action: 'list' }).then((all) => { config.all = all ?? {}; dirty = true; }, () => undefined);
      }
      return config.all ? settingsListing(config.all) : null;
    }
    if (open === 'role list') return read(() => assistantsListing(roleRows({ root }).roles));
    return null;
  };
  /** Draws a list for this screen and notes where its clicks go. */
  const listingRows = (screen: string, open: string, l: Listing, w: number, room: number, first: number): ViewRow[] => {
    const id = `${screen} ${open}`;
    const c = choices.get(id) ?? { at: 0, find: '', back: 0 };
    c.find = editor.buffer.startsWith('/') ? editor.buffer.slice(1).trim() : '';
    const now = pickedOf(l, c);
    if (now.item?.id !== c.id) c.back = 0;
    c.id = now.item?.id;
    c.at = now.at;
    const drawn = drawListing(l, c, w, room);
    c.back = Math.min(c.back, drawn.most);
    choices.set(id, c);
    listed = { l, c };
    drawn.rows.forEach((r, i) => { if (r.hits.length) hitRows.set(first + i, r.hits); });
    return drawn.rows;
  };
  /** Runs an action of a list: at once, or put in the box to be read first. */
  const actOn = (a: KeyAction) => {
    editor.buffer = a.command;
    if (a.run) onKey('\r', { name: 'return' }); else { message = ['press Enter to run it, or edit it first']; painted = null; dirty = true; }
  };
  const moveListed = (by: number) => {
    if (!listed) return;
    const items = foundIn(listed.l, listed.c.find);
    const to = Math.max(0, Math.min(items.length - 1, listed.c.at + by));
    Object.assign(listed.c, { at: to, id: items[to]?.id, back: 0, picked: true });
    dirty = true;
  };
  /** The automation sub-tabs: jobs with their state and actions, the latest runs, and the templates; the commands are in Help. */
  /** The groups of templates, which the list down the left holds; none when they cannot be read, which the rows say. */
  const groupItems = (): NavItem[] => { try { return templateGroups(automationOverview(client.root ?? '.', undefined, Date.now())).map((g) => ({ id: g.slug, label: g.name })); } catch { return []; } };
  const automationRows = (which: string, w: number): ReportRow[] => {
    try {
      const o = automationOverview(client.root ?? '.', undefined, Date.now());
      return which === 'schedule list' ? jobsViewRows(o, w) : which === 'schedule history 20' ? runsViewRows(o, w) : templatesViewRows(o, w, templateGroup);
    } catch (err) { return [{ text: `automations could not be read: ${(err as Error).message}`, color: 'red' }]; }
  };
  /** The automations' numbers for the brand bar and Home, read at most every few seconds. */
  let templateGroup = '';
  let kpiAt = 0;
  let kpiNow: JobsKpi | undefined;
  // The scope in the header, read at most every 5 seconds: it shows only once the company has more than one project.
  let scopeAt = 0; let scopeNow = '';
  const scopeLabel = (): string => {
    if (Date.now() - scopeAt < 5000) return scopeNow;
    scopeAt = Date.now();
    try { const root = client.root ?? '.'; scopeNow = hasScopes(root) ? scopeView(root).scope : ''; } catch { scopeNow = ''; }
    return scopeNow;
  };
  // Whether this computer is connected to a company server, read at most every 5 seconds.
  let whereAt = 0; let whereIs = whereHere();
  const whereNow = () => { if (Date.now() - whereAt >= 5000) { whereAt = Date.now(); whereIs = whereHere(); updateTo = newest(); } return whereIs; };
  // Whether the repository was ever set up, read at most every 5 seconds, so `setup` in another terminal shows here.
  let setUpAt = 0; let setUpNow = true;
  const notSetUp = (): boolean => {
    if (Date.now() - setUpAt < 5000) return !setUpNow;
    setUpAt = Date.now();
    try { setUpNow = !client.root || isSetUp(client.root); } catch { setUpNow = true; }
    return !setUpNow;
  };
  const automationKpi = (): JobsKpi | undefined => {
    if (Date.now() - kpiAt < 5000) return kpiNow;
    kpiAt = Date.now();
    try { kpiNow = kpiOf(automationOverview(client.root ?? '.', undefined, Date.now())); } catch { kpiNow = undefined; }
    return kpiNow;
  };
  let gitClicks = new Map<number, string>();
  /** The buttons and row actions on screen, by screen row. */
  let hitRows = new Map<number, Hit[]>();
  /** Sessions waiting for an answer, as Home says them. */
  const waitingLines = (): string[] => pane.waitingFor().map(({ session, tool }) => `${session.id} (${session.provider} · ${session.account}) asks to use ${tool}: open Agents to answer`);
  const editor = new LineEditor();
  let painted: string[] | null = null;
  let ticked = 0;
  let placed = '';
  let focus: string | null = null;
  const up = new Map<string, boolean>();
  /** The addresses each running project has printed, by its process: they stay when later output pushes them away. */
  const printedBy = new Map<string, { pid: number | null; links: string[] }>();
  let probing = false;
  let message: string[] = [];
  if (orderProblem) message = [orderProblem];
  let status: StatusView | null = null;
  /** The open Inbox items, read with the status; why they could not be read is shown instead of an empty Inbox. */
  let inboxItems: InboxLine[] = [];
  let inboxError: string | undefined;
  const readInbox = () => {
    try { inboxItems = openItems(new RoleStore(client.root ?? '.')); inboxError = undefined; }
    catch (err) { inboxItems = []; inboxError = (err as Error).message; }
  };
  let busy = false;
  let pendingAsk: { q: string; resolve: (a: string) => void; cancelOnLeave?: boolean } | null = null;
  /** The open command palette: the project's toolchain commands and which one is marked. */
  let palette: { items: Suggestion[]; at: number } | null = null;
  const drawPalette = () => {
    if (!palette) return;
    const first = Math.max(0, Math.min(palette.at - 3, palette.items.length - 7));
    message = ['Commands for this project   ↑↓ choose · Enter puts it in the input · Esc closes',
      ...palette.items.slice(first, first + 7).map((x, i) => `${first + i === palette!.at ? '>' : ' '} ${x.command.padEnd(32)} ${x.description}`)];
    dirty = true;
  };
  const tasks = new Map<string, string[]>();
  const links = new Map<string, { key: string; links: string[] }>();
  /** The services each project declares (Compose file or Procfile), read once per folder, and the tab open for each project. */
  const declared = new Map<string, ServiceDef[]>();
  const wanted = new Map<string, string>();
  const defsOf = (name: string): ServiceDef[] => {
    const dir = status?.projects.find((x) => x.name === name)?.dir;
    if (!dir || name.includes(':')) return [];
    if (!declared.has(dir)) declared.set(dir, discoverServices(dir));
    return arrange(declared.get(dir)!, (d) => d.name, order[`services:${name}`]);
  };
  const svc = (name: string) => { const defs = defsOf(name); return defs.length ? { defs, want: wanted.get(name), probe: (port: number) => up.get(`http://localhost:${port}`) } : undefined; };
  /** The services inside each project's folder, read once. */
  const inside = new Map<string, Inside[]>();
  /** The command each row of a project's side column stands for, by screen row. */
  let sideRows = new Map<number, SideRow>();
  let dirty = true;
  let agents: string | undefined;
  let done: (r: 'quit' | 'leave' | 'relaunch') => void = () => undefined;
  const finished = new Promise<'quit' | 'leave' | 'relaunch'>((r) => { done = r; });

  let heavyAt = 0;
  let refreshing = false;
  /** `heavy` also reads the work map, git and the usage ledger, which change slowly and cost far more than the status. */
  const refresh = async (heavy = true) => {
    try {
      status = await client.call<StatusView>('status');
      if (agentTab()) void pane.sendWaiting(client, status.entries.filter((e) => e.state === 'running').map((e) => e.name)).catch((err: Error) => { message = [err.message]; dirty = true; });
      for (const p of status.projects) {
        if (!tasks.has(p.name)) {
          tasks.set(p.name, []);
          client.call<{ tasks: string[] }>('describe', { project: p.name }).then((d) => { tasks.set(p.name, d.tasks); dirty = true; }).catch(() => undefined);
        }
        const e = status.entries.find((x) => x.name === p.name);
        if (e?.state === 'running') {
          const before = printedBy.get(p.name)?.pid === e.pid ? printedBy.get(p.name)!.links : [];
          printedBy.set(p.name, { pid: e.pid, links: services(before, e.tail).map((s) => `${s.label} ${s.url}`) });
          const key = `${e.pid}`;
          if (links.get(p.name)?.key !== key) {
            links.set(p.name, { key, links: [] });
            client.call<{ label: string; url: string }[]>('links', { project: p.name })
              .then((l) => { links.set(p.name, { key, links: l.map((x) => `${x.label} ${x.url}`) }); dirty = true; })
              .catch(() => undefined);
          }
        }
      }
      try { agents = agentSummary(new AgentOpsStore(), Date.now()); } catch { agents = undefined; }
      readInbox();
      dirty = true;
      if (Date.now() - dayAt > 60_000) readDay();
      if (!heavy) return;
      heavyAt = Date.now();
      if (focus === 'agents' && contextView) {
        const root = client.root ?? '.';
        const [loads, changes] = await Promise.all([accountLoads(root, accounts, pane.store), changedFiles(root)]);
        contextData = { loads, changes };
        contextDrawn = null;
      }
      // A workspace without a work map has no next item to show.
      nextWork = await client.call<{ item?: { id: string; title: string } | null }>('work.next').then((r) => r?.item ?? null).catch(() => null);
      // A folder without a work map or a repository simply has no such section.
      const list = <T>(method: string, params?: unknown) => client.call<T[]>(method, params).then((r) => (Array.isArray(r) ? r : [])).catch((): T[] => []);
      overview = { tasks: await list('work.list'), commits: await list('git.log', { n: 100 }) };
      if (focus === 'agents' && usageView) usageRows = await overviewRows(client.root ?? '.', accounts, status.entries.filter((e) => e.state === 'running').map((e) => e.name)).catch((err: Error): OverviewRow[] => [{ text: `usage could not be read: ${err.message}`, color: 'red' }]);
      if (focus === GIT_TAB) await readGit();
      dirty = true;
    } catch {
      /* the next tick tries again */
    }
  };

  const urlOf = (link: string) => link.slice(link.lastIndexOf(' ') + 1);

  /** A running process is not a ready service: ask each link whether it answers. */
  const probe = async () => {
    if (probing) return;
    probing = true;
    const printed = (status?.entries ?? []).filter((e) => e.kind === 'service' && e.state === 'running').flatMap((e) => services(printedBy.get(e.name)?.links ?? [], e.tail).map((s) => s.url));
    const ports = isProject(focus) ? defsOf(focus!).flatMap((d) => (d.port ? [`http://localhost:${d.port}`] : [])) : [];
    const urls = [...new Set([...[...links.values()].flatMap((l) => l.links.map(urlOf)), ...printed, ...ports])].filter((u) => /^https?:/i.test(u));
    await Promise.all(urls.map(async (url) => {
      let ok = false;
      try { ok = (await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' })).status < 500; } catch { ok = false; }
      if (up.get(url) !== ok) { up.set(url, ok); dirty = true; }
    }));
    probing = false;
  };

  /** The input as it stands: what Enter does on this tab, or the question that waits for an answer. */
  const inputFor = (): InputBox => {
    const s_ = status!;
    const active = /^onecrew:(\S+)/.exec(io.prompt?.() ?? '')?.[1] ?? '';
    if (pendingAsk) return { title: 'answer', hint: 'Type your answer', below: pendingAsk.q, notice: true };
    const below = footerLine(s_, { open: focus, parts: sectionsOf(focus) !== null, git: focus === GIT_TAB, list: listed !== null });
    if (focus === HELP_TAB) return { title: 'command', hint: 'search commands here…', right: active, below: 'Type to search  |  PageUp and PageDown move  |  Enter runs the line  |  Esc goes back' };
    if (focus === 'agents' && historyView) return { title: 'search', hint: 'search every chat by its title or first request…', below: '↑↓ choose  |  Enter or a click opens it  |  Alt+←→ accounts  |  Esc goes back' };
    if (focus === 'agents' && contextView) return { title: 'command', hint: 'Type a command, or note <text> to tell every agent something', below: 'Click a session to carry it on, or a rule to turn it on or off  |  note <text> tells every agent  |  rules add <text>' };
    if (focus === 'agents') return { title: 'command', hint: 'Type a command', below: 'Click an account or Alt+←→ to go to its sessions  |  usage commands run here' };
    const main = mainAccount();
    return { title: 'command', hint: main ? `Type a command, or ask <text> to ask ${accountName(main)}` : 'Type a command', right: active, below };
  };
  /** The rows between the bar and the input, which a tab fills. */
  /** The rows the input takes beyond one line of text. */
  const inputExtra = (): number => inputLines(editor.buffer, Math.max(20, pageCols - 4) - 3).rows.length - 1;
  const bodyRoom = (frame: Row[]): number => frame.length - barRow - 1 - INPUT_ROWS - inputExtra();

  const notice = (frame: Row[]) => {
    const shown = message.length > 11 ? [message[0]!, ...message.slice(-10)] : message;
    shown.forEach((t, i) => { frame[frame.length - INPUT_ROWS - inputExtra() - shown.length + i] = [{ t, c: 'yellow' }]; });
  };

  const draw = () => {
    if (!status || suspended) return;
    const full = measure();
    const w = pageCols;
    const h = Math.max(12, (stdout.rows ?? 30) - 1);
    const marked = new Map([...links].map(([name, l]) => [name, { key: l.key, links: l.links.map((x) => {
      const ready = up.get(urlOf(x));
      return ready === undefined ? x : `${ready ? '[up]' : '[down]'} ${x}`;
    }) }]));
    const view = focus ? { ...status, projects: status.projects.filter((p) => p.name === focus) } : status;
    const sub = isProject(focus);
    const projectsShown = !embedded && (sub || (!focus && section === 'projects'));
    const projectStrip = projectsShown ? chipStrip([{ id: '', label: 'All' }, ...projectTabs().map((t) => ({ id: t.id, label: `${t.badge || '○'} ${t.title}` })), ...[...consoles.keys()].map((id) => ({ id, label: id.length > 1 ? `shell ${id.slice(1)}` : 'shell' }))], focus ?? '', w) : null;
    subHits = projectStrip?.hits ?? [];
    const places = embedded || menuCols ? null : placeBar(hereNow()?.place.id ?? null, badges(), full);
    placeHits = places?.hits ?? [];
    const head: HeaderRow[] = embedded ? [] : [headerRow({ status, where: whereNow(), scope: scopeLabel(), theme, ...(clockNow() ? { clock: clockNow()! } : {}), ...(updateTo ? { update: updateTo } : {}) }, full), ...(places ? [places.segs] : []), [{ t: '─'.repeat(full), c: 'darkgray' }]];
    webLink = webLinkAt(head);
    themeLink = labelAt(head, themeLabel(theme));
    updateLink = updateTo ? labelAt(head, updateLabel(updateTo)) : null;
    searchLink = labelAt(head, SEARCH_LABEL);
    clockLink = clockNow() ? labelAt(head, clockNow()!) : null;
    // An open project has its services and tests beside its output, where the screen is wide enough.
    let side: SideRow[] = [];
    const shown = sub ? view.projects[0] : undefined;
    nested = null;
    const sv = shown ? svc(shown.name) : undefined;
    const beside = sv ? navWidth(w) + NAV_EDGE.length : 0;
    if (shown && w - beside >= SIDE_FROM) {
      if (!inside.has(shown.dir)) inside.set(shown.dir, servicesInside(shown.dir));
      side = projectSide({ project: shown.name, entry: status.entries.find((e) => e.name === shown.name), entries: status.entries, tasks: tasks.get(shown.name) ?? [], links: [...(links.get(shown.name)?.links ?? []), ...(status.entries.some((e) => e.name === shown.name && e.state === 'running') ? printedBy.get(shown.name)?.links ?? [] : [])], up, inside: inside.get(shown.dir)! }, h - head.length - 4);
    }
    const frame: Row[] = [...head, ...buildFrame(view, w, h - head.length - (projectStrip ? 2 : 0), editor.buffer, message, inputFor(), tasks, marked, agents, focus, accounts, nextWork, { ...overview, automations: automationKpi(), inbox: inboxItems, inboxError, day, notSetUp: notSetUp() }, section, side, inPanel() ? { name: scrolled!.name, show: (rows, inner) => { panelRows = rows; return showView(scrolled!, rows, wrapping() ? inner : undefined); } } : undefined, (rows) => { panelRows = rows; }, waitingLines(), svc,
      sv && { width: beside, rows: (first, height) => nest(`services:${shown!.name}`, [{ id: '', label: 'All services' }, ...sv.defs.map((d) => ({ id: d.name, label: d.name }))], sv.defs.some((d) => d.name === sv.want) ? sv.want! : '', w, height, head.length + (projectStrip ? 2 : 0) + first + 1, (id) => {
        if (id) wanted.set(shown!.name, id); else wanted.delete(shown!.name);
        scrolled = null;
      }) })];
    sideRows = new Map(scrolled && !inPanel() ? [] : side.flatMap((r, i): [number, SideRow][] => (r.fill ? [[barRow + 4 + (agents ? 1 : 0) + i, r]] : [])));
    if (scrolled && !inPanel()) {
      nested = null;
      const view = showView(scrolled, logRows(), wrapping() ? w : undefined);
      const diff = /^git (diff|show)[ ]?/.test(scrolled.name);
      const body: Row[] = view.lines.map((t) => [{ t, c: !diff ? (levelColor(t) === 'darkgray' ? 'gray' : levelColor(t)) : t.startsWith('@@') ? 'cyan' : t.startsWith('+') ? 'green' : t.startsWith('-') ? 'red' : 'gray' }]);
      // The answer fills exactly the rows it replaces, so the frame never grows past the screen and shows the prompt twice.
      const replaced = bodyRoom(frame);
      const answerRows: Row[] = [[{ t: answerHeading(message.at(-1), view.status, w - 1), c: 'yellow' as const }] as Row, ...body].slice(0, Math.max(1, replaced));
      while (answerRows.length < replaced) answerRows.push([]);
      frame.splice(barRow + 1, replaced, ...answerRows);
    }
    if (projectStrip) frame.splice(barRow + 1, 0, ...stripRows(projectStrip));
    if (focus === HELP_TAB) {
      const room = bodyRoom(frame);
      const body: Row[] = commandRows(known, readUsage(), helpScope, editor.buffer, room, helpTop, w).map((r) => [{ t: r.text, c: r.color }]);
      frame.splice(barRow + 1, room, ...body.slice(0, room), ...Array.from({ length: Math.max(0, room - body.length) }, (): Row => []));
    }
    plainRows = [];
    const homeShown = focus ? [] : homeRows(view, accounts, nextWork, { ...overview, automations: automationKpi(), inbox: inboxItems, inboxError, day, notSetUp: notSetUp() }, section, waitingLines(), w, local);
    rowProjects = new Map(homeShown.flatMap((r, i): [number, string][] => (r.project ? [[barRow + 2 + (projectStrip ? 2 : 0) + i, r.project]] : [])));
    const tab = scrolled ? null : agentTab();
    paneRows = new Map();
    talkRows = null;
    cardHits = null;
    gitClicks = new Map();
    hitRows = new Map(homeShown.flatMap((r, i): [number, Hit[]][] => (r.hits?.length ? [[barRow + 2 + (projectStrip ? 2 : 0) + i, r.hits]] : [])));
    const sections = !scrolled ? sectionsOf(focus) : null;
    viewRows = new Map();
    listed = null;
    if (!focus && section === 'projects' && !scrolled) {
      const l = listingOf(PROJECTS_TAB, '');
      if (l) {
        const top = projectStrip ? 2 : 0;
        const room = bodyRoom(frame) - top;
        hitRows = new Map();
        rowProjects = new Map();
        frame.splice(barRow + 1 + top, room, ...listingRows(PROJECTS_TAB, '', l, w, room, barRow + 2 + top).map((r): Row => r.segs));
        notice(frame);
      }
    }
    if (sections) {
      const room = bodyRoom(frame);
      const open = openOn(focus!);
      const here = atScreen(focus!, open)!;
      // In a page of the web app the page has the parts, so they are not drawn twice.
      const strip = embedded ? 0 : 2;
      const chips = chipStrip(here.place.parts.map((x) => ({ id: x.id, label: x.title })), here.part.id, w);
      subHits = embedded ? [] : chips.hits;
      // The Code place names the repository it shows, the workspace's or one project's part of it, and Templates the group.
      const inner = embedded || strip === 0 ? null
        : focus === GIT_TAB && status.projects.length ? { key: 'git', items: [{ id: '', label: 'Workspace' }, ...status.projects.map((p) => ({ id: p.name, label: p.name }))], open: gitScope, choose: scopeGit }
          : focus === WORK_TAB && open === 'schedule template list' ? ((items: NavItem[]) => (items.length ? { key: 'templates', items, open: items.some((i) => i.id === templateGroup) ? templateGroup : items[0]!.id, choose: (id: string) => { templateGroup = id; } } : null))(groupItems()) : null;
      const left = inner ? navWidth(w) + NAV_EDGE.length : 0, cw = w - left;
      const one = sections.filter((x) => x.command === open);
      // Each tab's overview is its own summary; a sub-tab shows its command's answer.
      const first = (): ReportRow[] => {
        if (focus === GIT_TAB) return gitData === undefined ? [{ text: 'Reading the repository...', color: 'darkgray' }] : gitSectionRows('changes', gitData, cw);
        const lines = sectionOverview(summarised(focus!), answers, w);
        if (focus === SETTINGS_TAB) return [...summary('Set up this workspace: projects, tools, agents and company', 'cyan', [{ label: 'Run setup', command: 'setup', run: true }], w), ...lines];
        return focus === QUALITY_TAB ? [...verdictRows(answers.get(VERDICT), w), ...lines] : lines;
      };
      const view_ = focus === GIT_TAB ? GIT_VIEWS[open] : undefined;
      const text = (): ReportRow[] => [...(one[0] && !one[0].auto ? summary(one[0].short, 'cyan', [{ label: 'Run', command: one[0].command, run: true }], cw) : []), ...reportRows(one, answers, cw)];
      // The other answers of this part are a click away, and one of them leads back.
      const others = [...(open === (here.part.section ?? '') ? [] : [here.part.section ?? '']), ...(here.part.also ?? [])].filter((c) => c !== open);
      const shortOf = (c: string): string => (c === (here.part.section ?? '') ? here.part.title : sections.find((x) => x.command === c)?.short ?? c);
      const links: ReportRow[] = others.length && !(focus === QUALITY_TAB && !open) ? buttons(others.map((c) => ({ label: c === (here.part.section ?? '') ? `‹ ${shortOf(c)}` : shortOf(c), command: `open:${c}`, run: true })), cw, 1) : [];
      const l = listingOf(focus!, open);
      const before = strip + (l ? links.length : 0);
      const all: (ReportRow & { segs?: Row; hits?: Hit[] })[] = l ? [...links, ...listingRows(focus!, open, l, cw, room - before, barRow + 2 + before)] : [...links, ...((): ReportRow[] => (view_ ? (gitData === undefined ? [{ text: 'Reading the repository...', color: 'darkgray' }] : gitSectionRows(view_, gitData && { ...gitData, pulls, issues, updates, updatesFirst }, cw))
        : focus === WORK_TAB && (open === 'schedule list' || open === 'schedule history 20' || open === 'schedule template list') ? automationRows(open, cw)
          : one.length ? text() : first()))()];
      const roomRows = room - strip;
      viewMost = Math.max(0, all.length - roomRows);
      viewTop = Math.min(viewTop, viewMost);
      const shownRows = all.slice(viewTop, viewTop + roomRows);
      showWhere(chips, all.length, roomRows, w);
      shownRows.forEach((r, i) => {
        if (r.hits?.length) hitRows.set(barRow + 2 + strip + i, r.hits);
        // A row of a table fills the input with its command; a section's heading opens or runs the section.
        if (r.command) (focus === GIT_TAB && (view_ || !one.length) ? gitClicks : viewRows).set(barRow + 2 + strip + i, r.command);
      });
      const nav = inner ? nest(inner.key, inner.items, inner.open, w, roomRows, barRow + 2 + strip, inner.choose) : [];
      // What the rows hold starts after the list, so what can be clicked in them does too.
      if (left) for (let y = barRow + 2 + strip; y < barRow + 2 + strip + roomRows; y++) { const hits = hitRows.get(y); if (hits) hitRows.set(y, hits.map((h) => ({ ...h, from: h.from + left, to: h.to + left }))); }
      const rows: Row[] = shownRows.map((r): Row => r.segs ?? [{ t: r.text, c: r.color }]);
      const body: Row[] = [...(embedded ? [] : stripRows(chips)), ...(nav.length ? nav.map((n, i): Row => [...n, ...(rows[i] ?? [])]) : rows)];
      frame.splice(barRow + 1, room, ...body, ...Array.from({ length: Math.max(0, room - body.length) }, (): Row => []));
      notice(frame);
    }
    if (focus === 'agents' && usageView && !scrolled) {
      const strip = accountStrip(accounts, OVERVIEW, w, undefined, order.agents);
      accountHits = strip.hits;
      const room = bodyRoom(frame);
      const reports = AGENT_REPORTS.flatMap((c): Row[] => [[], [{ t: REPORT_TITLE[c] ?? c, c: 'cyan' }], ...(answers.get(c)?.lines ?? ['reading…']).filter((l) => l.trim()).map((l): Row => [{ t: `  ${l}`, c: 'gray' }])]);
      const body: Row[] = [...stripRows(strip), ...(usageRows ?? [{ text: 'Reading what was recorded...', color: 'darkgray' as const }]).map((r): Row => [{ t: r.text, c: r.color }]), ...reports];
      frame.splice(barRow + 1, room, ...body.slice(0, room), ...Array.from({ length: Math.max(0, room - body.length) }, (): Row => []));
      notice(frame);
    }
    contextClicks = new Map();
    if (focus === 'agents' && contextView && !scrolled) {
      const strip = accountStrip(accounts, CONTEXT, w, undefined, order.agents);
      accountHits = strip.hits;
      const room = bodyRoom(frame);
      const answering = status.entries.filter((e) => e.state === 'running').map((e) => e.name);
      const into = openAccount()?.id;
      const rulesAt = (() => { try { return statSync(rulesFile(dataHome())).mtimeMs; } catch { return 0; } })();
      const key = `${w} ${into} ${answering.join()} ${rulesAt} ${Math.floor(Date.now() / BRANCH_RECHECK_MS)}`;
      // Laid out again only when something it shows changed: reading every session on each redraw held up the keys.
      if (contextDrawn?.key !== key) contextDrawn = { key, rows: contextRows(pane.store, w, answering, into, { ...(contextData ?? { changes: '' }), rules: ruleViews(dataHome()) }) };
      const rows = contextDrawn.rows;
      viewMost = Math.max(0, rows.length - (room - 2));
      viewTop = Math.min(viewTop, viewMost);
      const shown = rows.slice(viewTop, viewTop + room - 2);
      showWhere(strip, rows.length, room - 2, w);
      shown.forEach((r, i) => { if (r.command) contextClicks.set(barRow + 4 + i, r.command); if (r.hits?.length) hitRows.set(barRow + 4 + i, r.hits); });
      const body: Row[] = [...stripRows(strip), ...shown.map((r): Row => r.segs ?? [{ t: r.text, c: r.color }])];
      frame.splice(barRow + 1, room, ...body, ...Array.from({ length: Math.max(0, room - body.length) }, (): Row => []));
      notice(frame);
    }
    historyClicks = new Map();
    if (focus === 'agents' && historyView && !scrolled) {
      const strip = accountStrip(accounts, HISTORY, w, undefined, order.agents);
      accountHits = strip.hits;
      const room = bodyRoom(frame);
      const rows = room - 3;
      const all = pane.chats(accounts);
      const found = findChats(all, editor.buffer);
      historyAt = Math.max(0, Math.min(historyAt, found.length - 1));
      const top = Math.max(0, Math.min(historyAt - Math.floor(rows / 2), found.length - rows));
      const line = (c: Chat, i: number): Row => {
        const who = accounts.find((a) => a.id === c.account);
        const text = `${i === historyAt ? '›' : ' '} ${ago(c.at, Date.now()).padEnd(11)} ${cell(accountName(who ?? { id: c.account, provider: c.provider }), 24)} ${cell(c.project, 18)} ${c.title}`;
        return [{ t: text, c: i === historyAt ? 'cyan' : 'gray' }];
      };
      const shown = found.slice(top, top + rows);
      shown.forEach((c, i) => historyClicks.set(barRow + 5 + i, c));
      const empty = all.length ? `No chat's title or first request holds "${editor.buffer.trim()}".` : accounts.length ? 'No chats yet. Ask an account something and it is listed here.' : 'No chats yet: add an account first, with + Add account.';
      const body: Row[] = [...stripRows(strip), [{ t: `  ${'WHEN'.padEnd(11)} ${'ACCOUNT'.padEnd(24)} ${'PROJECT'.padEnd(18)} CHAT   ${found.length === all.length ? `(${all.length})` : `(${found.length} of ${all.length})`}`, c: 'darkgray' }], ...(shown.length ? shown.map((c, i) => line(c, top + i)) : [[{ t: `  ${empty}`, c: 'gray' as const }]])];
      frame.splice(barRow + 1, room, ...body, ...Array.from({ length: Math.max(0, room - body.length) }, (): Row => []));
      notice(frame);
    }
    if (tab) {
      const height = frame.length - barRow - 7 - inputExtra();
      const running = status.entries.filter((e) => e.state === 'running').map((e) => e.name);
      paneCols = pane.layoutFor(w);
      const strip = accountStrip(accounts, tab.account, w, !paneCols.nav, order.agents);
      accountHits = strip.hits;
      pane.accounts = accounts;
      const card = pane.drawnCard(tab.account, tab.provider, paneCols.talk);
      const lines = pane.rows(tab.account, tab.provider, w, height, running, paneBack, card?.rows.length ?? 0);
      // Scrolled past the first line, the count comes back to it, so the way down is as long as the way up.
      paneBack = Math.min(paneBack, pane.mostBack);
      lines.forEach((l, i) => paneRows.set(barRow + 4 + i, l));
      const wide = paneCols.talk;
      const said = (l: typeof lines[number]): Row => (l.spans
        ? [...l.spans.map((s) => ({ t: s.t, c: s.c, ...styled(s) })), { t: ' '.repeat(Math.max(0, wide - displayWidth(l.left))), c: 'gray' as const }]
        : [{ t: l.left.padEnd(wide), c: 'gray' as const }]);
      const cell = (x: typeof lines[number]['nav'], width: number): Row => {
        const text = (x?.t ?? '').padEnd(width);
        const color: Color = x?.c ?? 'gray';
        return [{ t: text, c: color, ...(x?.bold && paint(text, color) !== text ? { ansi: `\u001b[1m${paint(text, color)}` } : {}) }];
      };
      const bar: Row = [{ t: ' │ ', c: 'darkgray' }];
      const across = (l: typeof lines[number], talk: Row): Row => [
        ...(paneCols.nav ? cell(l.nav, paneCols.nav) : []), ...(paneCols.nav && wide ? bar : []), ...(wide ? talk : []), ...(paneCols.info && wide ? bar : []), ...(paneCols.info ? cell(l.info, paneCols.info) : []),
      ];
      const body: Row[] = [...stripRows(strip), ...lines.map((l) => across(l, said(l)))];
      talkRows = pane.talk ? { first: barRow + 4 + pane.talk.head, count: pane.talk.seen } : null;
      const over = (rows: Row[]) => {
        // What is drawn over the foot of the conversation is not part of what was said.
        if (talkRows) talkRows.count = Math.max(0, Math.min(talkRows.count, lines.length - Math.min(rows.length, lines.length) - pane.talk!.head));
        rows.slice(-lines.length).forEach((r, i, all) => { const at = lines.length - all.length + i; body[at + 2] = across(lines[at]!, r); });
      };
      if (card) {
        over(card.rows.map((r): Row => [{ t: r.text.padEnd(wide), c: r.color }]));
        const left = paneCols.nav ? paneCols.nav + 3 : 0;
        cardHits = { row: barRow + 4 + lines.length - card.rows.length + card.buttonRow, buttons: card.buttons.map((b) => ({ ...b, from: b.from + left, to: b.to + left })) };
      }
      // While a command is typed, the ones that fit are listed over the foot of the conversation.
      const menu = [...slashMenu(tab.provider, editor.buffer, pane.reported(tab.account)), ...fileMenu(client.root ?? '.', editor.buffer)];
      if (menu.length) {
        menuAt = Math.min(menuAt, menu.length - 1);
        over(menuRows(menu, menuAt, wide).map((r): Row => [{ t: r.text.padEnd(wide), c: r.chosen ? 'cyan' : 'darkgray' }]));
      }
      // What a question offers is read over the foot of the conversation, as the commands are.
      if (pendingAsk && message.length) over(message.map((m): Row => [{ t: m.slice(0, wide).padEnd(wide), c: 'yellow' }]));
      const current = pane.current(tab.account, tab.provider);
      const box = inputBox(editor.buffer, w, tab.account, { ...current, activeModel: pane.modelName(tab.account, current) }, running.includes(`agent:${current.id}`), pendingAsk?.q ?? message.at(-1), pane.detailsShown, Boolean(pendingAsk), Boolean(card), editor.cursor);
      inputColumn = box.column;
      inputRow = box.row;
      frame.splice(barRow + 1, frame.length, ...body, ...box.rows.map((r): Row => [{ t: r.text, c: r.color }]));
    }
    if (embedded && !focus && section === 'overview' && !scrolled) {
      const room = bodyRoom(frame);
      const text = said.flatMap((r): Row[] => [[{ t: `$ ${r.line}`, c: 'cyan' }], ...r.lines.flatMap((l) => wrapWords(l, w, '  ')).map((t): Row => [{ t, c: r.state === 'failed' ? 'red' : 'gray' }]), ...(r.state === 'running' ? [[{ t: heading(r), c: 'yellow' }] as Row] : []), []]);
      if (!text.length) text.push([{ t: 'Type a command, such as: status, start, git status, next', c: 'gray' }], [{ t: 'Ctrl+K in the page searches everything; the pages are in the menu at the left', c: 'darkgray' }]);
      mostBack = Math.max(0, text.length - room);
      back = Math.min(back, mostBack);
      const end = text.length - back;
      const shown = text.slice(Math.max(0, end - room), end);
      frame.splice(barRow + 1, room, ...shown, ...Array.from({ length: Math.max(0, room - shown.length) }, (): Row => []));
      hitRows = new Map();
      rowProjects = new Map();
      notice(frame);
    }
    let shellCursor = '';
    // On Windows, node-pty's helper writes an error over the screen when it gives back a terminal whose program has ended.
    for (const [id, pane_] of consoles) if (pane_.ended) { pane_.close(); if (process.platform === 'win32') setTimeout(() => { if (!gone) onResize(); }, 700).unref(); consoles.delete(id); if (focus === id) { show(''); return; } }
    const console_ = !scrolled && focus?.startsWith('$') ? consoles.get(focus) : undefined;
    if (console_) {
      console_.resize(...consoleSize());
      const view = console_.view();
      const body: Row[] = view.lines.map((t) => [{ t, c: 'gray' }]);
      frame.splice(barRow + 1, frame.length, ...body, [{ t: 'Ctrl+] goes to the Inbox and keeps the shell; type exit to close it', c: 'darkgray' }]);
      shellCursor = `\u001b[${barRow + 2 + view.y};${menuCols + view.x + 1}H`;
    }
    finderHits = new Map();
    if (finder) {
      const room = h - barRow - 1;
      const found = findItems(finder.items, finder.typed);
      finder.at = Math.max(0, Math.min(finder.at, found.length - 1));
      const list = finderRows(found, finder.typed, finder.at, w, room);
      list.forEach((x, i) => { if (x.at !== undefined) finderHits.set(barRow + 2 + i, x.at); });
      frame.splice(barRow + 1, frame.length, ...list.map((x): Row => x.segs));
      shellCursor = `\u001b[${barRow + 2};${menuCols + 10 + finder.typed.length}H`;
    }
    const menu = menuCols ? placeRows(hereNow()?.place.id ?? null, badges(), Math.max(0, frame.length - head.length)) : [];
    menuHits = new Map(menu.flatMap((x, i): [number, PlaceId][] => (x.id ? [[head.length + 1 + i, x.id]] : [])));
    const marking = anchor && end_ ? areaNow() : null;
    const drawn = (row: Row): string => flat(row.map((x) => x.ansi ?? paint(x.t, x.c)).join(''));
    const rows = frame.map((row, index) => {
      // The header runs over the menu and is not text to select.
      if (index < head.length) { plainRows.push(''); return drawn(row) + ' '.repeat(Math.max(0, full - row.reduce((n, x) => n + x.t.length, 0))); }
      const beside = menu.length ? drawn(menu[index - head.length]!.segs) : '';
      let text = '';
      let used = 0;
      const plain = columns(flat(row.map((x) => x.t).join('')), 0, w);
      plainRows.push(plain + ' '.repeat(Math.max(0, w - displayWidth(plain))));
      for (const seg of row) {
        const whole = flat(seg.t), t = displayWidth(whole) <= w - used ? whole : cell(whole, Math.max(0, w - used));
        // Cells with colours of their own are used whole; cut short, they fall back to the plain colour.
        text += seg.ansi && t === whole ? flat(seg.ansi) : paint(t, seg.c);
        used += displayWidth(t);
      }
      const whole = text + ' '.repeat(Math.max(0, w - used));
      const inside = marking && index + 1 >= marking.y && index + 1 < marking.y + marking.rows ? span(marking.top + index + 2 - marking.y, anchor!, end_!, marking.cols) : null;
      return beside + (inside ? reversed(whole, marking!.x - 1 + inside[0], marking!.x - 1 + inside[1]) : whole);
    });
    const changed = frameDiff(painted, rows);
    painted = rows;
    // The cursor sits inside the input box, above its closing edge and the line under it.
    if (!tab) { const box = inputFrame(editor.buffer, w, inputFor(), editor.cursor); inputColumn = box.column; inputRow = box.row; }
    const cursor = shellCursor ? shellCursor : `\u001b[${h - 2 - inputExtra() + inputRow};${menuCols + inputColumn}H`;
    // Nothing new is not written at all, so a selection the person is making is left alone.
    // Cursor hidden while rows are rewritten, so it does not jump around.
    if (changed || cursor !== placed) stdout.write(`\u001b[?2026h\u001b[?25l${changed}${cursor}\u001b[?25h\u001b[?2026l`);
    placed = cursor;
    dirty = false;
  };

  /** Empties the message area and repaints from scratch; nothing running is touched. */
  const clearView = () => { message = []; painted = null; stdout.write('\u001b[2J'); dirty = true; };

  let timer: NodeJS.Timeout | undefined;
  let painter: NodeJS.Timeout | undefined;
  let prober: NodeJS.Timeout | undefined;

  const leave = (r: 'quit' | 'leave' | 'relaunch') => {
    gone = true;
    for (const shell of consoles.values()) shell.close();
    clearInterval(timer);
    clearInterval(pulling);
    clearInterval(painter);
    clearInterval(prober);
    stdout.off('resize', onResize);
    unsubscribe();
    stdin.off('keypress', keys.take);
    keys.flush();
    // Before raw input ends, as in suspend.
    stdout.write(themeOff(theme) + MOUSE_OFF + '\u001b[?2004l\u001b[?7h\u001b[?1049l');
    if (stdin.isTTY) stdin.setRawMode(false);
    process.off('exit', restore);
    process.off('SIGINT', interrupted);
    for (const s of ENDING) process.off(s, ended);
    void tellGuard({ screen: false });
    process.off('uncaughtExceptionMonitor', crashed);
    done(r);
  };

  /** Moves whatever is on show by this many lines: an answer, the list of commands, a conversation or a project's output. */
  const wheel = (by: number) => {
    if (embedded && !scrolled && !where()) { back = Math.max(0, Math.min(mostBack, back - by)); dirty = true; return; }
    // A sub-tab stops at its last row: the furthest is measured when it is drawn.
    if (!scrolled && ((focus === 'agents' && contextView) || sectionsOf(focus))) { viewTop = Math.max(0, Math.min(viewMost, viewTop + by)); dirty = true; return; }
    if (!scrolled && focus === HELP_TAB) helpTop = Math.max(0, Math.min(lastOffset(known, helpScope, editor.buffer, logRows() + 2, pageCols), helpTop + by));
    else if (!scrolled && agentTab()) paneBack = Math.max(0, Math.min(pane.mostBack, paneBack - by));
    else { scroll(by).catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
    dirty = true;
  };

  /** A fault while handling one key or click is said on screen instead of ending the program. */
  const onKey = (...args: Parameters<typeof handleKey>) => {
    try { handleKey(...args); } catch (err) { message = [`that did not work: ${(err as Error).message}`]; painted = null; dirty = true; }
  };
  // A scroll or click whose escape arrived apart from the rest is put back together here, not typed into the input.
  const keys = inputGuard(onKey);
  // In raw input Ctrl+C is a key, so an interrupt comes from another program of this window. It may have changed how the
  // window reads keys too, so that is set again.
  const interrupted = () => {
    if (gone || suspended) return;
    if (stdin.isTTY) { stdin.setRawMode(false); stdin.setRawMode(true); }
    startMouse();
    painted = null; dirty = true;
  };
  const ended = (s: NodeJS.Signals) => { if (!gone) leave('quit'); setTimeout(() => process.exit(s === 'SIGTERM' ? 143 : 129), 1500).unref(); };
  const crashed = (err: Error) => { appendFileSync(join(dataHome(), 'crash.log'), `${new Date().toISOString()} ${err.stack ?? String(err)}\n`); };

  /** Runs `account add` and `account login`, and shows the account's tab where the sign-in runs. */
  const connect = (line: string): boolean => {
    const connected = connectCommand(line, accounts, (account) => pane.signIn(account.id, account.provider as PaneProvider, client.root), ops);
    if (!connected) return false;
    if (connected.choose) { offerLogin(connected.choose); return true; }
    if (connected.account) { if (!accounts.some((a) => a.id === connected.account!.id)) accounts = [...accounts, connected.account]; showAccount(connected.account.id); show('agents'); }
    message = [connected.message];
    // The list is read again, so what was added and what was already there are both shown.
    void lookForAgents().catch(() => undefined);
    return true;
  };

  /** Asks something in the message area; leaving the tab, or Esc, drops the question. */
  const askHere = (q: string, shown: string[]) => new Promise<string>((resolve) => { message = shown; pendingAsk = { q, resolve, cancelOnLeave: true }; dirty = true; });
  /** Why a question cannot be asked now, or null. A click that cannot be served says so; it is never dropped silently. */
  const cannotAsk = (what: string): string | null => {
    if (pendingAsk) return `answer the open question first, or press Esc to drop it; then ${what}`;
    if (busy) return `${[...asked.values()].find((r) => r.state === 'running')?.line ?? 'the last command'} is still running: wait for it to finish, then ${what}`;
    return null;
  };

  /** Says why, under what an open question shows, so its choices stay in view. */
  const notNow = (why: string) => { message = pendingAsk ? [...message.filter((m) => m !== why), why] : [why]; painted = null; dirty = true; };

  /** Adding an account: which provider, then whether to use a sign-in already on this computer, then a name. */
  const offerAccount = (wanted?: string) => {
    const wait = cannotAsk('add the account');
    if (wait) { notNow(wait); return; }
    // On the agents tab the question is asked where the accounts are; anywhere else it starts on the Inbox.
    if (focus !== 'agents') { show(''); section = 'overview'; }
    const choices = addChoices();
    void (async () => {
      const picked = pickChoice(wanted ?? await askHere('provider number or name (Esc cancels)', choiceLines(choices)), choices);
      if (!picked) { message = ['no account added']; return; }
      if (!picked.adds) {
        const yes = /^y(es)?$/i.test((await askHere('open its sign-in in a new window? y opens it, Enter cancels', [picked.note])).trim());
        message = [yes ? await openSignIn(picked.id) : 'no window opened'];
        return;
      }
      const provider = picked.id as PaneProvider;
      if ((await foundSignIns({ store: ops })).includes(provider)) {
        const who = (await identify([{ id: provider, provider, own: true }]))[0]?.name;
        const which_ = (await askHere('1 or 2 (Esc cancels)', HERE_LINES(provider, who))).trim();
        if (which_ === '1') { connect(`account add ${provider} --here`); return; }
        if (which_ !== '2') { message = ['no account added']; return; }
      }
      const name = (await askHere('account name (Enter picks one, Esc cancels)', [`${picked.name}: name the new account, such as work. Its sign-in opens on its own tab.`])).trim();
      if (name === '0') { message = ['no account added']; return; }
      connect(`account add ${picked.id} ${name.replace(/\s+/g, '-')}`);
    })().catch((err: Error) => { message = [err.message]; }).finally(() => { dirty = true; });
  };

  /** A sign-in that did not say which account: they are listed, and nothing starts until one is chosen. */
  const offerLogin = (list: readonly Account[]) => {
    const wait = cannotAsk('sign in');
    if (wait) { notNow(wait); return; }
    void askHere('account number or name (Esc cancels)', ['Sign in to which account?', ...accountLines(list)]).then((typed) => {
      const picked = typed.trim() === '0' ? undefined : pickAccount(typed, list);
      if (picked) connect(`account login ${picked.id}`); else message = ['no sign-in started'];
    }).catch((err: Error) => { message = [err.message]; }).finally(() => { dirty = true; });
  };

  const openChat = (chat: Chat) => {
    if (!accounts.some((a) => a.id === chat.account)) { message = [`that chat was held with ${chat.account}, which is not one of your accounts now. Add it, or carry the chat on in another: continue ${chat.session ?? ''}`.trim()]; dirty = true; return; }
    const said = pane.openChat(chat);
    showAccount(chat.account);
    message = [said];
  };

  /** Clocks in, or out when a session is open: the button in the top row and F9. */
  const clock = (): void => {
    if (!day) { message = ['clocking in is for people of a company: onecrew host connect https://<address> connects this computer to yours']; dirty = true; return; }
    if ('problem' in day) { message = [day.problem]; readDay(); dirty = true; return; }
    if (clocking) return;
    clocking = true;
    const say = (text: string) => { message = [...message, ...insideText(text).replace(/\u001b\[[\d;]*m/g, '').split('\n')].slice(-9); dirty = true; };
    message = [];
    void io.run(day.day.since ? 'clockout' : 'clockin', say, async () => '').catch((err: Error) => say(err.message)).finally(() => { clocking = false; readDay(); });
  };
  let clocking = false;
  const chooseNested = (id: string, choose: (id: string) => void) => { viewTop = 0; choose(id); painted = null; dirty = true; };

  /** What was typed in the message box, on its way to the agent. */
  const tellAgent = (request: string, to: { account: string; provider: PaneProvider }) => {
    asked.delete(where());
    message = [];
    paneBack = 0;
    pane.closePeek();
    busy = true;
    pane.say(request, to.account, to.provider, client)
      .then((answer) => { if (answer) message = [answer]; })
      .catch((err: Error) => { message = [err.message]; })
      .finally(() => { busy = false; dirty = true; void refresh(); });
  };

  let pasting = false;
  /** The keys that move in the typed text or change it. False when the key means something else. */
  const editKey = (str: string | undefined, key?: { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean }): boolean => {
    const inChat = !scrolled && !pendingAsk && agentTab() !== null;
    if (key?.ctrl && key.name === 'y') { editor.yank(); return true; }
    if (key?.meta && (key.name === 'return' || key.name === 'enter') && inChat) { editor.type('\n'); return true; }
    // A backslash at the end of a line continues it, where the terminal keeps Alt+Enter for itself.
    if (key?.name === 'return' && inChat && editor.buffer.endsWith('\\') && editor.cursor === editor.buffer.length) { editor.backspace(); editor.type('\n'); return true; }
    if (!editor.buffer) return false;
    if (key?.meta && key.name === 'backspace') { editor.dropWord(); return true; }
    if (key?.meta || key?.shift) return false;
    if (key?.ctrl) {
      const does: Record<string, () => void> = { a: () => editor.home(), e: () => editor.end(), u: () => editor.dropLine(), w: () => editor.dropWord(), left: () => editor.wordLeft(), right: () => editor.wordRight() };
      const run = key.name && Object.hasOwn(does, key.name) ? does[key.name] : undefined;
      run?.();
      return run !== undefined;
    }
    const does: Record<string, () => void> = { left: () => editor.left(), right: () => editor.right(), home: () => editor.home(), end: () => editor.end(), delete: () => editor.del() };
    const run = key?.name && str === undefined && Object.hasOwn(does, key.name) ? does[key.name] : undefined;
    run?.();
    return run !== undefined;
  };

  /** Answers the question on the card, by key or click; `d` opens or folds its details. */
  const answerCard = (key: CardKey) => {
    painted = null;
    dirty = true;
    if (key === 'd') { pane.toggleCard(); return; }
    const here = agentTab();
    if (!here) return;
    pane.handle(CARD_ANSWERS[key], here.account, here.provider, client, openVendorWindow)
      .then((answer) => { message = answer ? [answer] : []; })
      .catch((err: Error) => { message = [err.message]; })
      .finally(() => { dirty = true; void refresh(); });
  };

  /** `ask <text>` from any tab: the request goes to the main account, and its tab opens on the answer. */
  const askAgent = (request: string) => {
    const to = mainAccount();
    if (!request) { message = [to ? `usage: ask <text>. It goes to ${accountName(to)}; account default <name> chooses another` : 'usage: ask <text>']; return; }
    if (!to) { message = ['no coding agent account yet: account add']; return; }
    showAccount(to.id);
    show('agents');
    pane.ask(request, to.id, to.provider as PaneProvider, client).then((said) => { if (said) message = [said]; }).catch((err: Error) => { message = [err.message]; }).finally(() => { paneBack = 0; painted = null; dirty = true; void refresh(); });
  };

  const handleKey = (str: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string } | undefined) => {
    if (swallowReply(str, key?.sequence)) return;
    if (palette) {
      if (key?.name === 'up' || key?.name === 'down') { palette.at = (palette.at + (key.name === 'up' ? palette.items.length - 1 : 1)) % palette.items.length; drawPalette(); return; }
      const chosen = palette.items[palette.at]!;
      palette = null;
      message = [];
      dirty = true;
      if (key?.name === 'return' || key?.name === 'enter') { editor.buffer = `!${chosen.command}`; return; }
      if (key?.name === 'escape') return;
    }
    const seen = mouse.take(str, key?.sequence);
    if (seen !== 'no') {
      const pressed = seen && seen !== 'more' && seen.button === 0 && !seen.release;
      if (pressed && finder) { const at = seen.x > menuCols ? finderHits.get(seen.y) : undefined; choose(at === undefined ? undefined : findItems(finder.items, finder.typed)[at]); return; }
      if (pressed && seen.x <= menuCols && menuHits.has(seen.y)) { unselect(); goPlace(menuHits.get(seen.y)!); return; }
      const placeHit = pressed && seen.y === HEADER_ROWS ? placeHits.find((x) => seen.x >= x.from && seen.x <= x.to) : undefined;
      if (placeHit) { unselect(); goPlace(placeHit.id); return; }
      if (pressed && searchLink && seen.y === searchLink.y && seen.x >= searchLink.from && seen.x <= searchLink.to) { openFinder(); return; }
      // The page counts its columns from its own edge; the header runs over the menu.
      const click = seen && seen !== 'more' && seen.y > barRow + 1 ? { ...seen, x: Math.max(1, seen.x - menuCols) } : seen;
      if (click && click !== 'more' && !click.release && (click.button === 64 || click.button === 65)) {
        if (finder) { finder.at = Math.max(0, finder.at + (click.button === 64 ? -1 : 1)); dirty = true; return; }
        const over = agentTab() && !scrolled ? paneAt(click.x) : 'talk';
        if (over !== 'talk') { pane.scrollPane(over, click.button === 64 ? -3 : 3); dirty = true; return; }
        if (nested && click.x <= nested.width) { navAt.top = Math.max(0, navAt.top + (click.button === 64 ? -3 : 3)); dirty = true; return; }
        const page = nested ? { from: nested.width + NAV_EDGE.length, cols: pageCols - nested.width - NAV_EDGE.length } : { from: 0, cols: pageCols };
        if (listed && !scrolled) { if (click.x - page.from > page.cols * 0.45 && page.cols >= BESIDE_FROM) { listed.c.back = Math.max(0, listed.c.back + (click.button === 64 ? -3 : 3)); dirty = true; } else moveListed(click.button === 64 ? -1 : 1); return; }
        wheel(click.button === 64 ? -3 : 3);
        return;
      }
      if (!click || click === 'more') return;
      if (dragging) {
        if (!click.release && click.button === 32) return;
        const held = dragging;
        dragging = null;
        if (click.release) { drop(held, click.x, click.y); return; }
      }
      const grab = (row: string, id: string, at: (x: number, y: number) => string | undefined) => { if (movable(row).includes(id)) dragging = { row, id, x: click.x, y: click.y, at }; };
      const under = (hits: () => { id: string; from: number; to: number }[], rows: number[]) => (x: number, y: number) => (rows.includes(y) ? hits().find((h) => x >= h.from && x <= h.to)?.id : undefined);
      if (themeLink && click.y === themeLink.y && click.x >= themeLink.from && click.x <= themeLink.to) {
        if (click.button === 0 && !click.release) switchTheme();
        return;
      }
      if (clockLink && click.y === clockLink.y && click.x >= clockLink.from && click.x <= clockLink.to) {
        if (click.button === 0 && !click.release) clock();
        return;
      }
      const onUpdate = updateLink && click.y === updateLink.y && click.x >= updateLink.from && click.x <= updateLink.to;
      if (onUpdate || (webLink && click.y === webLink.y && click.x >= webLink.from && click.x <= webLink.to)) {
        if (click.button === 0 && !click.release) {
          const say = (text: string) => { message = [...message, ...insideText(text).replace(/\u001b\[[\d;]*m/g, '').split('\n')].slice(-9); dirty = true; };
          message = [];
          io.run(onUpdate ? 'upgrade --check' : 'ui open', say, async () => '0').catch((err: Error) => say(err.message));
        }
        return;
      }
      // The tabs drawn are the tabs that work: a project's stay in view while its output is scrolled back.
      const subHit = (click.y === barRow + 2 || click.y === barRow + 3) ? subHits.find((x) => click.x >= x.from && click.x <= x.to) : undefined;
      if (subHit && click.button === 0 && !click.release) {
        const part = sectionsOf(focus) ? hereNow()?.place.parts.find((x) => x.id === subHit.id) : undefined;
        if (part) { openPart(part); return; }
        grab('projects', subHit.id, under(() => subHits, [barRow + 2, barRow + 3]));
        show(subHit.id || PROJECTS_TAB);
        return;
      }
      // The list down the left of the open tab: a click opens an item, and a service can be dragged to another place.
      if (nested && click.x <= nested.width && click.y >= barRow + 4) {
        const { key, rows, width, choose } = nested, id = rows.get(click.y);
        if (id === undefined || click.button !== 0 || click.release) return;
        grab(key, id, (x, y) => (x <= width ? rows.get(y) : undefined));
        chooseNested(id, choose);
        return;
      }
      const chip = focus === 'agents' && (click.y === barRow + 2 || click.y === barRow + 3) ? accountHits.find((x) => click.x >= x.from && click.x <= x.to) : undefined;
      if (chip?.id === '+add' && click.button === 0 && !click.release) { offerAccount(); return; }
      if (chip?.id === '+sessions' && click.button === 0 && !click.release) { pane.toggle('nav'); painted = null; dirty = true; return; }
      if (chip && click.button === 0 && !click.release) { grab('agents', chip.id, under(() => accountHits, [barRow + 2, barRow + 3])); showAccount(chip.id); const now = agentTab(); if (now) pane.step(now.account, now.provider, 0); return; }
      const beside = isProject(focus) && click.x > pageCols - PROJECT_SIDE - 1 ? sideRows.get(click.y) : undefined;
      if (beside && click.button === 0 && !click.release) {
        const direct = beside.run && !editor.buffer && !pendingAsk;
        editor.buffer = beside.fill!;
        if (direct) onKey('\r', { name: 'return' }); else { message = ['press Enter to run it, or edit it first']; dirty = true; }
        return;
      }
      const onCard = cardHits && click.y === cardHits.row && !scrolled ? cardHits.buttons.find((b) => click.x >= b.from && click.x <= b.to) : undefined;
      if (onCard && click.button === 0 && !click.release) { answerCard(onCard.key); return; }
      const onRow = !scrolled ? paneRows.get(click.y) : undefined;
      const side = paneAt(click.x);
      if (onRow?.fold !== undefined && side === 'talk' && click.button === 0 && !click.release) { pane.toggleSteps(onRow.fold); painted = null; dirty = true; return; }
      const picked = side === 'nav' ? onRow?.nav : side === 'info' ? onRow?.info : undefined;
      if (picked && (picked.session || picked.action) && click.button === 0 && !click.release) {
        const here = agentTab()!;
        const { action } = picked;
        const chosen = picked.session ? pane.store.list().find((x) => x.id === picked.session) : undefined;
        const drop = picked.drop && click.x >= paneCols.nav - 1;
        if (drop) pane.askDelete(picked.drop!);
        else if (action === 'delete' && side === 'nav') void pane.deleteAsked(client).then((t) => { message = [t]; painted = null; dirty = true; }).catch((err: Error) => { message = [err.message]; dirty = true; });
        else if (action === 'new') { pane.askNew(here.account, here.provider); pane.closePeek(); }
        else if (action?.startsWith('new:')) { const to = pane.newWith(action.slice(4)); if (to && to.id !== here.account) showAccount(to.id); pane.closePeek(); }
        else if (action?.startsWith('move:')) { const r = pane.moveTo(pane.current(here.account, here.provider), action.slice(5)); message = [r.said]; if (r.to) showAccount(r.to.id); } else if (action === 'close-info') pane.toggle('info');
        else if (action === 'keep') message = [pane.keepSession()];
        else if (action === 'delete') void pane.remove(pane.current(here.account, here.provider).id, here.account, client).then((t) => { message = [t]; painted = null; dirty = true; }).catch((err: Error) => { message = [err.message]; dirty = true; });
        else if (action === 'fold-outside') pane.fold('outside');
        else if (action?.startsWith('outside:')) {
          const to = accounts.find((a) => a.id === picked.account) ?? { id: here.account, provider: here.provider };
          message = [pane.adopt(to.id, to.provider as PaneProvider, action.slice(8))];
          if (to.id !== here.account) showAccount(to.id);
          pane.closePeek();
        } else if (action?.startsWith('diff:')) { if (!editor.buffer && !busy) { pane.closePeek(); editor.buffer = `/diff ${action.slice(5)}`; onKey('\r', { name: 'return' }); } } else if (chosen) {
          pane.pick(chosen, picked.sub);
          if (chosen.account !== here.account) showAccount(chosen.account);
        }
        paneBack = 0;
        painted = null;
        dirty = true;
        return;
      }
      // A button or a row's action: it runs at once, or waits in the input where it changes or removes something.
      const button = !scrolled ? hitRows.get(click.y)?.find((h) => click.x >= h.from && click.x <= h.to) : undefined;
      if (button?.command.startsWith('pick:') && click.button === 0 && !click.release) {
        // A click chooses; a click on the chosen one does what Enter does.
        const id = button.command.slice(5);
        if (listed && listed.c.id === id && listed.c.picked) actOn(keysNow(listed.l, listed.c)[0]!);
        else if (listed) { Object.assign(listed.c, { id, back: 0, picked: true }); dirty = true; }
        return;
      }
      if (button && click.button === 0 && !click.release) {
        if (button.command.startsWith('open:')) { openSection(button.command.slice(5)); return; }
        const direct = button.run && !editor.buffer && !pendingAsk;
        editor.buffer = button.command;
        if (direct) onKey('\r', { name: 'return' }); else { message = ['press Enter to run it, or edit it first']; dirty = true; }
        return;
      }
      const onHistory = focus === 'agents' && historyView && !scrolled ? historyClicks.get(click.y) : undefined;
      if (onHistory && click.button === 0 && !click.release) { openChat(onHistory); return; }
      const onContext = focus === 'agents' && contextView && !scrolled ? contextClicks.get(click.y) : undefined;
      if (onContext && click.button === 0 && !click.release) { editor.buffer = onContext; message = ['press Enter to carry it on in this account, or edit it first']; dirty = true; return; }
      const onGit = focus === GIT_TAB && !scrolled ? gitClicks.get(click.y) : undefined;
      if (onGit && click.button === 0 && !click.release) { editor.buffer = onGit; message = ['press Enter to run it, or edit it first']; dirty = true; return; }
      const section_ = !scrolled && sectionsOf(focus) ? viewRows.get(click.y) : undefined;
      if (section_ && click.button === 0 && !click.release) {
        // From the overview a click opens the section; inside it, a click runs it again.
        if (openOn(focus!)) void runSection(section_); else openSection(section_);
        return;
      }
      select(click);
      return;
    }
    if (finder) {
      const found = findItems(finder.items, finder.typed);
      if (key?.name === 'escape' || (key?.ctrl && (key.name === 'k' || key.name === 'c'))) choose(undefined);
      else if (key?.name === 'return' || key?.name === 'enter') { if (found.length) choose(found[finder.at]); }
      else if (key?.name === 'up' || key?.name === 'down') finder.at = found.length ? (finder.at + (key.name === 'up' ? found.length - 1 : 1)) % found.length : 0;
      else if (key?.name === 'pageup' || key?.name === 'pagedown') finder.at = Math.max(0, Math.min(found.length - 1, finder.at + (key.name === 'pageup' ? -10 : 10)));
      else if (key?.name === 'backspace') { finder.typed = finder.typed.slice(0, -1); finder.at = 0; }
      else if (str && str >= ' ' && !key?.ctrl && !key?.meta) { finder.typed += str; finder.at = 0; }
      dirty = true;
      return;
    }
    const typingInto = !scrolled && !pendingAsk && focus?.startsWith('$') ? consoles.get(focus) : undefined;
    if (typingInto) {
      const data = key?.sequence ?? str ?? '';
      if (data === '\u001d') show('');
      else typingInto.write(data);
      return;
    }
    if (key?.name === 'paste-start') { pasting = true; return; }
    if (key?.name === 'paste-end') { pasting = false; dirty = true; return; }
    if (pasting) {
      const enter = key?.name === 'return' || key?.name === 'enter';
      // Only an agent takes several lines; a command is one.
      editor.type(enter ? (agentTab() && !scrolled ? '\n' : ' ') : key?.name === 'tab' ? '  ' : str && str >= ' ' ? str : '');
      dirty = true;
      return;
    }
    if (key?.ctrl && key.name === 'k' && !pendingAsk) { openFinder(); return; }
    if (editKey(str, key)) { helpTop = 0; menuAt = 0; dirty = true; return; }
    if (str === '?' && !editor.buffer && !pendingAsk && !agentTab()) { editor.buffer = 'help keys'; onKey('\r', { name: 'return' }); return; }
    // On a screen that lists things the arrows choose, Enter does the first action and Alt with a letter does the others.
    if (listed && !pendingAsk && !scrolled && !key?.ctrl && (!editor.buffer || editor.buffer.startsWith('/'))) {
      if (!key?.meta && (key?.name === 'up' || key?.name === 'down')) { moveListed(key.name === 'up' ? -1 : 1); return; }
      if (!key?.meta && (key?.name === 'pageup' || key?.name === 'pagedown')) { listed.c.back = Math.max(0, listed.c.back + (key.name === 'pageup' ? -10 : 10)); dirty = true; return; }
      if (key?.name === 'escape' && editor.buffer) { editor.buffer = ''; dirty = true; return; }
      const act = key?.name === 'return' || key?.name === 'enter' ? keysNow(listed.l, listed.c)[0] : key?.meta ? keysNow(listed.l, listed.c).find((a) => a.key === key.name) : undefined;
      if (act) { actOn(act); return; }
    }
    // While an answer or a list is on show and nothing is typed, the arrows move it instead of recalling history.
    const arrow = key?.name === 'up' ? -1 : key?.name === 'down' ? 1 : 0;
    // In the history the arrows move the marked chat, and Enter opens it.
    if (focus === 'agents' && historyView && !scrolled && !pendingAsk) {
      if (arrow && !key?.meta) { historyAt += arrow; dirty = true; return; }
      if (key?.name === 'return' || key?.name === 'enter') {
        const chosen = findChats(pane.chats(accounts), editor.buffer)[historyAt];
        if (chosen && !/^(tab|home|help|history|ask|quit|account)\b/.test(editor.buffer.trim())) { editor.buffer = ''; openChat(chosen); return; }
      }
    }
    // An answer that is open is moved by the arrows whatever is typed below it; Esc closes it.
    if (arrow && !key?.meta && !pendingAsk && (scrolled?.answer || focus === HELP_TAB || sectionsOf(focus) !== null || (!editor.buffer && (scrolled || (agentTab() && paneBack > 0))))) { wheel(arrow); return; }
    // With wrap off, Shift+Left and Shift+Right move a project's output sideways.
    if (key?.shift && !key.ctrl && !key.meta && (key.name === 'left' || key.name === 'right') && !wrapping() && isProject(focus)) {
      const by = key.name === 'right' ? 20 : -20;
      void (async () => { if (!scrolled) await scroll(-1); if (scrolled) scrolled = shiftView(scrolled, by); dirty = true; })().catch((err: Error) => { message = [err.message]; dirty = true; });
      return;
    }
    const here = scrolled ? null : agentTab();
    if (here && cardHits && !editor.buffer && !pendingAsk && !key?.ctrl && !key?.meta && pane.cardTakes(here.account, here.provider, str?.toLowerCase())) { answerCard(str!.toLowerCase() as CardKey); return; }
    if (here && key?.name === 'escape' && !editor.buffer && !pendingAsk && pane.closePeek()) { painted = null; dirty = true; return; }
    // Esc stops the agent, and what waited to be sent comes back into the box; with a text typed it clears that first.
    if (here && key?.name === 'escape' && !pendingAsk && !/^[/@]/.test(editor.buffer)) {
      const open = pane.current(here.account, here.provider);
      if (editor.buffer) { editor.clear(); message = ['cleared; Ctrl+Y brings it back']; dirty = true; return; }
      if (pane.busy(open.id, status?.entries.filter((e) => e.state === 'running').map((e) => e.name) ?? [])) {
        void pane.handle('stop', here.account, here.provider, client, openVendorWindow).then((said) => { const back = pane.takeUnsent(); if (back && !editor.buffer) editor.buffer = back; message = said ? [said] : []; dirty = true; return refresh(); }).catch((err: Error) => { message = [err.message]; dirty = true; });
        return;
      }
    }
    if (here && key?.name === 'tab' && key.shift && !pendingAsk) {
      const open = pane.current(here.account, here.provider);
      pane.choose(open);
      void pane.handle(`edits ${open.edits ? 'off' : 'on'}`, here.account, here.provider, client, openVendorWindow).then((said) => { message = said ? [said] : []; dirty = true; });
      return;
    }
    if (here && key?.meta && key.name === 'n' && !pendingAsk) { if (!pane.sessionsOpen) pane.fresh(here.account, here.provider); else pane.askNew(here.account, here.provider); painted = null; dirty = true; return; }
    if (here && (key?.name === 'pageup' || key?.name === 'pagedown' || key?.name === 'end')) {
      paneBack = key.name === 'end' ? 0 : Math.max(0, Math.min(pane.mostBack, paneBack + (key.name === 'pageup' ? logRows() : -logRows())));
      painted = null;
      dirty = true;
      return;
    }
    // In an account tab the arrows walk what was asked in the open session, as in the program's own terminal.
    if (here && arrow && !key?.meta) editor.load(pane.asked(pane.current(here.account, here.provider).id));
    const offered = here && !editor.recalling ? [...slashMenu(here.provider, editor.buffer, pane.reported(here.account)), ...fileMenu(client.root ?? '.', editor.buffer)] : [];
    if (offered.length && !key?.meta && (key?.name === 'up' || key?.name === 'down')) { menuAt = (menuAt + (key.name === 'up' ? offered.length - 1 : 1)) % offered.length; dirty = true; return; }
    if (offered.length && key?.name === 'tab') { editor.buffer = `${offered[Math.min(menuAt, offered.length - 1)]!.name} `; menuAt = 0; dirty = true; return; }
    // Enter on a half typed command completes it first; a finished one runs.
    if (offered.length && (key?.name === 'return' || key?.name === 'enter') && !offered.some((c) => c.name === editor.buffer)) { const chosen = offered[Math.min(menuAt, offered.length - 1)]!.name; editor.buffer = VALUED.includes(chosen) ? `${chosen} ` : chosen; menuAt = 0; dirty = true; return; }
    if (here && key?.meta && key.name === 's') { pane.toggle('nav'); painted = null; dirty = true; return; }
    if (here && key?.meta && key.name === 'i') { pane.toggle('info'); painted = null; dirty = true; return; }
    if (here && key?.meta && key.name === 't') { pane.toggleSteps(); painted = null; dirty = true; return; }
    if (here && key?.meta && (key.name === 'up' || key.name === 'down')) { const to = pane.step(here.account, here.provider, key.name === 'up' ? -1 : 1); if (to.account !== here.account) showAccount(to.account); paneBack = 0; painted = null; dirty = true; return; }
    // Alt+Up and Alt+Down step through the list down the left, as they do through the sessions of an account.
    if (nested && !pendingAsk && key?.meta && (key.name === 'up' || key.name === 'down')) {
      const { items, open, choose } = nested, at = items.findIndex((i) => i.id === open);
      chooseNested(items[(at + (key.name === 'up' ? items.length - 1 : 1)) % items.length]!.id, choose);
      return;
    }
    if (focus === 'agents' && key?.meta && (key.name === 'left' || key.name === 'right')) { switchAccount(key.name === 'right' ? 1 : -1); return; }
    // Alt+Left and Alt+Right step through the parts of a place, as a click on them would.
    if (sectionsOf(focus) && !scrolled && key?.meta && (key.name === 'left' || key.name === 'right')) {
      const at = hereNow()!;
      const parts = at.place.parts;
      openPart(parts[(parts.indexOf(at.part) + (key.name === 'right' ? 1 : parts.length - 1)) % parts.length]!);
      return;
    }
    if (isProject(focus) && key?.meta && (key.name === 'left' || key.name === 'right')) {
      const ids = projectTabs().map((t) => t.id);
      show(ids[(ids.indexOf(focus!) + (key.name === 'right' ? 1 : ids.length - 1)) % ids.length]!);
      return;
    }
    if ((focus === HELP_TAB || sectionsOf(focus) || (embedded && !where())) && !scrolled && (key?.name === 'pageup' || key?.name === 'pagedown')) { wheel(key.name === 'pageup' ? -logRows() : logRows()); return; }
    // Alt+1 to Alt+7 open a place; Ctrl+Left and Ctrl+Right move along the menu.
    const next = tabKey([...PLACE_IDS], hereNow()?.place.id ?? 'inbox', key) as PlaceId | null;
    if (next !== null) { goPlace(next); return; }
    const paged = key?.name === 'pageup' ? -logRows() : key?.name === 'pagedown' ? logRows() : key?.name === 'home' ? 'oldest' as const : key?.name === 'end' || (key?.name === 'escape' && scrolled) ? 'follow' as const : null;
    if (paged !== null) { scroll(paged).catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
    if (key?.name === 'escape' && anchor) { unselect(); painted = null; dirty = true; return; }
    // Ctrl+L draws the whole screen again, as terminals expect; the web asks for it when a page reconnects.
    if (key?.ctrl && key.name === 'l') { onResize(); return; }
    // Escape closes the nearest thing first: an open command or file list in an agent tab, before the tab itself.
    if (key?.name === 'escape' && !pendingAsk && agentTab() && editor.buffer && /^[/@]/.test(editor.buffer)) { editor.buffer = ''; menuAt = 0; dirty = true; return; }
    if (key?.name === 'escape') {
      if (pendingAsk) { const a = pendingAsk; pendingAsk = null; a.resolve('0'); }
      else if (scrolled || focus || section !== 'overview') show('');
      else if (!busy && !embedded) leave('leave');
      return;
    }
    if (key?.ctrl && key.name === 'c') {
      if (!editor.buffer && injectedInterrupt(openedAt)) return;
      const job = runningShell();
      if (editor.buffer) editor.buffer = '';
      else if (job) client.call('stop', { names: [job.name] }).then(() => { message = [`stopped ${job.name}`]; return refresh(); }).catch((err: Error) => { message = [err.message]; dirty = true; });
      else if (!busy && !embedded) leave('leave');
      dirty = true;
      return;
    }
    if (key?.ctrl && key.name === 'l') { clearView(); return; }
    if (key?.name === 'f9') { clock(); return; }
    if (key?.name === 'f3') { find(sought, key.shift ? 1 : -1).catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
    if (key?.name === 'return' || key?.name === 'enter') {
      const typed = pendingAsk ? editor.buffer : editor.submit();
      let line = pendingAsk ? typed : bare(typed);
      editor.buffer = '';
      dirty = true;
      // Neither an answer, a command nor a message to an agent.
      if (isActivation(typed)) { message = [ACTIVATION_NOTE]; return; }
      if (pendingAsk) { const a = pendingAsk; pendingAsk = null; a.resolve(line); return; }
      if (!line.trim()) return;
      // Moving between tabs is always possible; anything else waits its turn and stays typed, so it is not lost.
      if (busy && !/^\/{0,2}(tab|home|focus|help)\b/.test(line.trim())) { editor.buffer = typed; message = [`not sent yet: ${[...asked.values()].find((r) => r.state === 'running')?.line ?? 'the last command'} is still running; press Enter again when it finishes`]; return; }
      // On an agent's tab the box talks to the agent; a command starts with `/`, or comes from Ctrl+K.
      const talking = agentTab();
      let forPane = false;
      if (talking) {
        const now = pane.current(talking.account, talking.provider);
        const to = boxLine(typed, talking.provider, pane.reported(talking.account), knownVerbs, { running: pane.isLive(talking.account, talking.provider), asked: cardHits !== null, answering: pane.busy(now.id, status?.entries.filter((e) => e.state === 'running').map((e) => e.name) ?? []) });
        if (to.to === 'agent') { tellAgent(to.line, talking); return; }
        forPane = to.to === 'pane';
        line = to.line;
      }
      if (!line.trim()) return;
      if (!forPane && ['clear', 'cls'].includes(line.trim())) { clearView(); return; }
      const [verb, name] = line.trim().split(/\s+/);
      countUse(line, known);
      // `help keys` answers with the keys, like outside the deck; the other forms open the Help screen.
      if (!forPane && (verb === 'help' || verb === '?') && !['keys', 'tabs', 'about'].includes(name ?? '')) { showHelp(name); return; }
      if (verb === 'tab' && name === 'move') { moveTab(line.trim().split(/\s+/).slice(2)); return; }
      if (verb === 'tab' && name === 'reset' && !isProject('reset')) { keepOrder({}, ['tabs are back in their usual order']); return; }
      if ((verb === 'tab' || verb === 'focus') && name === 'projects') { show(PROJECTS_TAB); return; }
      if (verb === 'ask') { askAgent(line.trim().slice(3).trim()); return; }
      if (verb === 'history') { show('agents'); showAccount(HISTORY); editor.buffer = line.trim().slice(7).trim(); return; }
      const adding = /^account\s+add(?:\s+(\S+))?$/.exec(line.trim());
      if (adding && (!adding[1] || pickChoice(adding[1], addChoices())?.adds === false)) { offerAccount(adding[1]); return; }
      try {
        if (connect(line)) return;
      } catch (err) { message = [(err as Error).message]; return; }
      if (verb === 'shell') { openShell(name).catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
      if (verb === 'theme') { switchTheme(name); return; }
      if (verb === 'wrap') {
        setWrapping(name !== 'off' && (name === 'on' || !wrapping()));
        message = [wrapping() ? 'wrap on: a long line continues on the next rows (wrap off cuts it with an ellipsis)' : 'wrap off: a long line is cut with an ellipsis (Shift+Left and Shift+Right move sideways; expand shows one in full)'];
        painted = null;
        dirty = true;
        return;
      }
      if (verb === 'service') {
        const arg = line.trim().slice(7).trim();
        const name = focus && isProject(focus) ? focus : undefined;
        const names = name ? defsOf(name).map((d) => d.name) : [];
        if (!name) message = ['open a project tab first, then service <name> shows one of its services'];
        else if (!names.length) message = [`${name} declares no services (no Compose file or Procfile)`];
        else if (!arg || arg === 'all') { wanted.delete(name); message = []; }
        else if (names.includes(arg)) { wanted.set(name, arg); message = []; }
        else message = [`${name} has no service '${arg}'; it runs: ${names.join(', ')}`];
        scrolled = null; painted = null; dirty = true;
        return;
      }
      if (verb === 'expand') { expand().catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
      if (verb === 'find') { find(line.trim().slice(4).trim(), -1).catch((err: Error) => { message = [err.message]; dirty = true; }); return; }
      if (verb === 'mouse') {
        wantMouse = name !== 'off';
        if (wantMouse) startMouse(); else stdout.write(MOUSE_OFF);
        message = [wantMouse ? 'mouse on: click a tab; drag over text to copy it' : 'mouse off: your terminal selects text; switch tabs with use <project> or tab <name>'];
        return;
      }
      // `reload` alone restarts the product; with a project, or on the tab of one that can, it reloads that project.
      if (verb === 'reload' && !name && !status?.projects.find((p) => p.name === focus)?.reload) { leave('relaunch'); return; }
      // `account list` and the like are the product's own commands; `account <name>` shows that account.
      if (verb === 'account' && name && !['list', 'discover', 'remove', 'enable', 'disable', 'default', 'verify'].includes(name)) {
        const found = pickAccount(name, accounts);
        if (!found) { message = [`no coding agent account '${name ?? ''}'. Connected: ${accounts.map((a) => a.id).join(', ') || 'none'}   (onecrew account list shows all accounts)`]; return; }
        showAccount(found.id);
        show('agents');
        return;
      }
      const slug = line.trim().split(/\s+/)[2];
      if (verb === 'tab' && name === 'templates' && slug) { templateGroup = slug; show(WORK_TAB); openSection('schedule template list'); return; }
      if ((verb === 'tab' || verb === 'focus') && name === 'agents') { show('agents'); return; }
      if ((verb === 'tab' || verb === 'focus') && name === 'git') {
        if (!status?.git) { message = ['this workspace is not a git repository']; return; }
        // `tab git <project>` scopes the view to one project's folder; `tab git` shows the workspace repository.
        if (slug && !status.projects.some((p) => p.name === slug)) {
          message = [`no project '${slug}' to scope the Git tab   projects: ${status.projects.map((p) => p.name).join(', ') || 'none'}`];
          return;
        }
        show(GIT_TAB);
        scopeGit(slug ?? '');
        return;
      }
      if ((verb === 'tab' || verb === 'focus') && name === 'help') { show(HELP_TAB); return; }
      if ((verb === 'tab' || verb === 'focus') && name) {
        // A place by its name, with one of its parts or not; then the names the parts went by before.
        const place = PLACES.find((p) => p.id === name);
        const named = (list: readonly Part[], word: string) => list.find((x) => x.id === word || x.title.toLowerCase() === word);
        const older: Record<string, string> = { quality: 'checks', roles: 'assistants', map: 'tasks' };
        const word = older[name] ?? name;
        const part = place ? (slug ? named(place.parts, slug.toLowerCase()) : undefined) : isProject(name) ? undefined : named(PLACES.flatMap((p) => p.parts), word);
        if (part) { openPart(part); return; }
        if (place && slug) { message = [`${place.title} has no part '${slug}'   parts: ${place.parts.map((x) => x.id).join(', ')}`]; return; }
        if (place) { goPlace(place.id); return; }
      }
      if ((verb === 'tab' || verb === 'focus') && (name === 'context' || name === 'history')) { show('agents'); showAccount(name === 'context' ? CONTEXT : HISTORY); return; }
      // On its own tab a section's command fills its section.
      const own = sectionsOf(focus)?.find((x) => x.command === line.trim());
      if (own) { openSection(own.command); void runSection(own.command); return; }
      // Projects and commands are top tabs; their old section names still lead there.
      if (verb === 'home') { show(''); return; }
      if (verb === 'tab' && name && /^[1-7]$/.test(name)) { goPlace(PLACE_IDS[Number(name) - 1]!); return; }
      if (verb === 'focus' || verb === 'tab') {
        // `tab web`, `focus web`; a position on the bar works too.
        const wanted = !name || name === 'home' || name === 'inbox' ? '' : status?.projects.find((p) => p.name === name)?.name;
        if (wanted === undefined) message = [`no tab or project '${name}'   projects: ${status?.projects.map((p) => p.name).join(', ') ?? ''}`];
        else show(wanted);
        return;
      }
      busy = true;
      let origin = where();
      const mine: Said = { line: line.trim(), lines: [], state: 'running', since: Date.now() };
      asked.set(origin, mine);
      if (embedded && !origin) { said.push(mine); if (said.length > 100) said.shift(); }
      present(mine);
      // Colour codes would show as stray characters here. What is said belongs to the tab the command was typed on.
      const out = (text: string) => {
        mine.lines.push(...insideText(text).replace(/\u001b\[[\d;]*m/g, '').split('\n'));
        if (where() === origin) present(mine);
        dirty = true;
      };
      const finish = () => { if (/^(clockin|clockout|timesheet|hr)\b/.test(mine.line)) readDay(); if (mine.state === 'running') mine.state = 'finished'; busy = false; if (where() === origin) present(mine); void refresh(); };
      const ask = (q: string) => new Promise<string>((resolve) => { pendingAsk = { q, resolve }; dirty = true; });
      if (focus === 'agents' && contextView && /^(note|continue)\s/.test(line.trim())) {
        const a = openAccount();
        if (!a) { asked.delete(origin); message = ['connect a coding agent first: account add']; busy = false; return; }
        pane.handle(line, a.id, a.provider as PaneProvider, client, openVendorWindow)
          .then((answer) => { out(answer ?? ''); if (/^continue/.test(line.trim()) && /carries on|opened it/.test(answer ?? '')) showAccount(a.id); })
          .catch((err: Error) => { mine.state = 'failed'; out(err.message); })
          .finally(finish);
        return;
      }
      // `stop web` typed in an agent's tab is a command for the project, not a message for the agent.
      const [lead = '', named = ''] = line.trim().split(/\s+/);
      const aboutProject = !talking && /^(start|stop|restart|rebuild|logs|free|debug)$/.test(lead) && (named === 'all' || isProject(named));
      const inAgent = aboutProject ? null : agentTab();
      if (inAgent) {
        // The conversation records what is asked here, so no separate heading is kept.
        asked.delete(origin);
        message = [`$ ${line.trim()} · sent`];
        // Everything a command says on this tab stays on it: a line as a notice, more as part of the conversation.
        let held: string[] = [];
        let recorded = false;
        const keep = () => {
          if (held.length > 1) { pane.record(inAgent.account, inAgent.provider, line.trim(), held, !recorded); recorded = true; held = []; message = []; paneBack = 0; }
          dirty = true;
        };
        const here = (text: string) => { held.push(...insideText(text).replace(/\u001b\[[\d;]*m/g, '').split('\n')); if (where() === origin) message = held.slice(-1); dirty = true; };
        const asking = (q: string) => { keep(); return ask(q); };
        (forPane ? pane.handle(line, inAgent.account, inAgent.provider, client, openVendorWindow) : Promise.resolve(null)).then(async (answer) => {
          if (answer === null) { const r = await io.run(line, here, asking); if (r === 'quit') leave('quit'); return; }
          const moved = pane.takeMoved();
          if (moved) showAccount(moved.id);
          const reply = pane.takeCopy();
          if (reply) { await copySelection(reply, (sequence) => stdout.write(sequence)); painted = null; message = [`copied the last reply: ${reply.split('\n').length} line(s)`]; return; }
          if (where() === origin) { show('agents'); message = []; }
          // A setting answered on the spot is written into the conversation, so it is seen to have happened.
          if (answer && /^\/(model|thinking|effort|status|permissions)\b/.test(line.trim())) { pane.record(inAgent.account, inAgent.provider, line.trim(), answer.split('\n')); paneBack = 0; }
          else if (answer) here(answer);
        }).catch((err: Error) => here(err.message)).finally(() => { keep(); busy = false; void refresh(); });
        return;
      }
      const before = io.active?.();
      io.run(line, out, ask)
        .then((r) => {
          if (r === 'quit') { leave('quit'); return; }
          const now = io.active?.();
          // The tab follows the project only when the command chose one; any other command leaves the person where they are.
          if (now !== undefined && (now !== before || verb === 'use') && !focus?.startsWith('@') && (now ?? '') !== (focus ?? '')) { asked.delete(origin); show(now ?? ''); origin = where(); asked.set(origin, mine); present(mine); }
        })
        .catch((err: Error) => { mine.state = 'failed'; out(err.message); })
        .finally(finish);
      return;
    }
    if (key?.name === 'backspace') { editor.backspace(); helpTop = 0; dirty = true; return; }
    if (key?.name === 'up') { editor.up(); dirty = true; return; }
    if (key?.name === 'down') { editor.down(); dirty = true; return; }
    if (key?.name === 'tab') {
      const here = status?.projects.find((p) => p.name === focus);
      // On a project with nothing typed, Tab opens the palette of what its toolchain offers. Nothing runs from it.
      if (here && !editor.buffer) {
        try {
          const items = suggestCommands(here.dir);
          if (items.length) { palette = { items, at: 0 }; drawPalette(); return; }
          message = ['no toolchain found here; add your own commands in .onecrew/commands.json'];
        } catch (err) { message = [(err as Error).message]; }
        dirty = true;
        return;
      }
      if (here && editor.buffer.startsWith('!') && editor.buffer.includes(' ')) {
        const done = completePath(editor.buffer, here.dir);
        editor.buffer = done.line;
        if (done.hits.length > 1) message = [done.hits.join('  ')];
        dirty = true;
        return;
      }
      const names = [...(status?.projects.map((p) => p.name) ?? []), 'all'];
      const hits = editor.complete([...(io.commands ?? []), 'focus', 'tab', 'home', 'mouse', 'reload'], names);
      if (hits.length) message = [hits.join('  ')];
      dirty = true;
      return;
    }
    if (str && str >= ' ' && !key?.ctrl) { editor.type(str); helpTop = 0; dirty = true; }
  };

  const onResize = () => { painted = null; stdout.write('\u001b[2J'); dirty = true; };
  const unsubscribe = client.onEvent((e) => {
    if (scrolled && e.event === 'log' && e.name === scrolled.name) scrolled.newer += e.lines.length;
    if (e.event === 'state' || e.event === 'log') dirty = true;
  });
  // A lone Esc is told from the start of a key sequence by waiting; the default half second reads as a hung screen.
  emitKeypressEvents(stdin, { escapeCodeTimeout: 50 } as never);
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();
  stdin.on('keypress', keys.take);
  process.once('exit', restore);
  process.on('SIGINT', interrupted);
  for (const s of ENDING) process.on(s, ended);
  void tellGuard({ screen: true });
  process.on('uncaughtExceptionMonitor', crashed);
  void lookForAgents().catch(() => undefined);
  try {
    await refresh(false);
    io.ready?.();
    stdout.write('\u001b]0;OneCrew OS\u0007');
    stdout.write('\u001b[?1049h\u001b[?7l\u001b[?2004h' + themeOn(theme) + '\u001b[2J');
    startMouse();
    draw();
    void refresh();
    if (stdin.isTTY) void loadShellDeps().then((found) => (typeof found === 'string' ? ensureShellDeps((line) => { message = [...message, line].slice(-9); dirty = true; }) : null));
  } catch (err) {
    io.ready?.();
    leave('leave');
    throw err;
  }
  // A tick is skipped while the last is still reading, so a slow disk or repository cannot pile them up.
  timer = setInterval(() => {
    // A shown runs list with a run still going is read again, so the run is followed as it moves.
    const runsShown = (focus === 'agents' && usageView) || (focus === WORK_TAB && openOn(WORK_TAB) === 'runs');
    if (runsShown && shouldFollow(answers.get('runs'), Date.now())) void runSection('runs');
    if (refreshing) return;
    refreshing = true;
    void refresh(Date.now() - heavyAt >= 5000).finally(() => { refreshing = false; });
  }, 1000);
  // A screen that cannot be drawn says why and stays, instead of ending the program under the person.
  painter = setInterval(() => {
    // A reply in progress is drawn as it goes, with its time counting.
    const answering = agentTab();
    if (answering && Date.now() - ticked > 150 && pane.busy(pane.current(answering.account, answering.provider).id, status?.entries.filter((e) => e.state === 'running').map((e) => e.name) ?? [])) { ticked = Date.now(); dirty = true; }
    const going = asked.get(where());
    if (going?.state === 'running' && message[0]?.startsWith(heading(going).slice(0, heading(going).lastIndexOf(' running '))) && !scrolled && message[0] !== heading(going)) { message = [heading(going), ...message.slice(1)]; dirty = true; }
    if (!dirty) return; try { draw(); } catch (err) { dirty = false; message = [`the screen could not be drawn: ${(err as Error).message}`]; stdout.write(`\u001b[1;1H\u001b[2K${message[0]}  (type home, or reload)`); } }, 50);
  // The background service going away (restarted, upgraded) starts the product fresh rather than leaving a dead screen.
  client.onClose?.(() => { if (!gone) leave('relaunch'); });
  prober = setInterval(() => void probe(), 1500);
  stdout.on('resize', onResize);
  return finished;
}

/**
 * The line over an open answer: the command and how it ended, then where the view is. On a narrow screen the key hints
 * in brackets go first, then the rest is cut with an ellipsis, so the line never runs past the edge.
 */
export function answerHeading(said: string | undefined, status: string, width: number): string {
  const join = (where: string) => (said ? `${said}   |   ${where}` : where);
  const full = join(status);
  if (displayWidth(full) <= width) return full;
  const short = join(status.replace(/\s*\([^)]*\)\s*$/, ''));
  return displayWidth(short) <= width ? short : cell(short, width).trimEnd();
}

/** Text of one row: a line break, tab or bell in it would move everything drawn after it. */
/** A bold, slanted or struck out part of a row, where the terminal shows colors at all. */
const styled = (s: Span): { ansi?: string } => {
  const codes = [s.bold ? 1 : 0, s.italic ? 3 : 0, s.strike ? 9 : 0].filter(Boolean);
  return codes.length && coloring() ? { ansi: `\u001b[${codes.join(';')}m${paint(s.t, s.c)}` } : {};
};
const flat = (t: string): string => t.replace(/[\u0000-\u001a\u001c-\u001f\u007f]/g, ' ');

function buildFrame(
  s: StatusView, w: number, h: number, buffer: string, message: string[], input: InputBox,
  tasks: Map<string, string[]>, links: Map<string, { key: string; links: string[] }>, agents?: string, open: string | null = null, accounts: { id: string; provider: string }[] = [], nextWork: { id: string; title: string } | null = null, overview: Overview = {}, section: HomeView = 'overview', side: SideRow[] = [], back?: Back, drawn?: (rows: number) => void, waiting: string[] = [], svcOf?: SvcOf, nav?: { width: number; rows: (first: number, height: number) => Row[] },
): Row[] {
  const frame: Row[] = [];
  if (agents) frame.push([{ t: agents, c: 'gray' }]);
  const footer: Row[] = [];
  // A long notice or error wraps between words instead of running off the right edge; the newest nine rows show.
  for (const m of message.flatMap((one) => wrapWords(`> ${one}`, Math.max(10, w - 1), '  ')).slice(-9)) footer.push([{ t: m, c: 'yellow' }]);
  footer.push(...inputFrame(buffer, w, input).rows.map((r): Row => [{ t: r.text, c: r.color }]));

  const agentTasks = s.entries.filter((e) => e.kind === 'job' && e.name.startsWith('agent:') && e.state === 'running');
  // An agent task gets a panel like a project does, so its output and its questions are in view.
  // The open tab also shows what was run in it with `!`, with its state and exit code.
  const shells = open ? s.entries.filter((e) => e.name === `${open}:sh`) : [];
  const asProjects = [...agentTasks, ...shells].map((e) => ({ name: e.name, kind: 'scripts', dir: e.name, gitChanged: 0, reload: false }) as unknown as ProjectView);
  // Only projects the daemon says are running get a panel; stopped ones drop to the notes line, so the deck
  // never keeps real estate for something the user stopped.
  // The open project always has its panel, running or not, so its state and actions are in view.
  const started = open ? [...s.projects, ...asProjects] : asProjects;
  const idle: ProjectView[] = [];
  const jobs = s.entries.filter((e) => e.kind === 'job' && !agentTasks.includes(e) && !shells.includes(e));
  const space = h - frame.length - footer.length - (idle.length || jobs.length ? 1 : 0);
  const wide = (side.length ? w - PROJECT_SIDE - 3 : w) - (nav?.width ?? 0);
  const cols = wide >= 110 && started.length >= 2 ? 2 : 1;
  const rows = Math.max(1, Math.ceil(started.length / cols));
  const ph = Math.floor(space / rows);

  if (!open) {
    frame.length = 0;
    for (const r of homeRows(s, accounts, nextWork, overview, section, waiting, w)) frame.push(r.segs ?? [{ t: r.rule ? '─'.repeat(w) : r.text, c: r.color }]);
    if (agents) frame.push([{ t: agents, c: 'gray' }]);
  } else {
    const pw = cols === 2 ? Math.floor((wide - 1) / 2) : wide;
    const first = frame.length;
    for (let i = 0; i < started.length; i += cols) {
      const mine = (x: ProjectView) => x.name === open;
      const of = (x: ProjectView) => panel(s, x, pw, ph, tasks, links, back && back.name === x.name ? back : undefined, mine(x) ? drawn : undefined, mine(x) ? svcOf : undefined);
      const left = of(started[i] as ProjectView);
      const right = cols === 2 && started[i + 1] ? of(started[i + 1] as ProjectView) : null;
      for (let r = 0; r < ph; r++) frame.push(right ? [...(left[r] ?? []), { t: ' ', c: 'gray' }, ...(right[r] ?? [])] : left[r] ?? []);
    }
    side.forEach((s, i) => {
      const row = frame[first + i] ?? (frame[first + i] = []);
      const used = row.reduce((n, x) => n + x.t.length, 0);
      row.push({ t: `${' '.repeat(Math.max(0, wide - used))} │ `, c: 'darkgray' }, { t: s.text, c: s.color });
    });
    // The list of what is inside the project goes down the left of everything else.
    if (nav) nav.rows(first, frame.length - first).forEach((cells, i) => { frame[first + i] = [...cells, ...frame[first + i]!]; });
  }
  const notes = [
    ...idle.map((p) => `${p.name}: start ${p.name}`),
    ...jobs.map((j) => `${j.name}: ${j.state === 'running' ? `running ${age(j.startedAt)}` : stateText(j).toLowerCase()}`),
  ];
  if (open && notes.length) frame.push([{ t: 'not running / jobs: ' + notes.join('   '), c: 'darkgray' }]);
  while (frame.length > h - footer.length) frame.pop();
  while (frame.length < h - footer.length) frame.push([]);
  return [...frame, ...footer];
}

type SvcOf = (name: string) => { defs: ServiceDef[]; want: string | undefined; probe: (port: number) => boolean | undefined } | undefined;

/** A scrolled-back view of one project's output, drawn in the rows its panel has. */
interface Back { name: string; show: (rows: number, inner: number) => { status: string; lines: string[] } }

function panel(s: StatusView, p: ProjectView, w: number, h: number, tasks: Map<string, string[]>, links: Map<string, { key: string; links: string[] }>, back?: Back, drawn?: (rows: number) => void, svcOf?: SvcOf): Row[] {
  const inner = w - 4;
  const e = s.entries.find((x) => x.name === p.name) ?? ({ state: 'stopped', answers: [], tail: [], exitCode: null } as unknown as EntryView);
  const color = colorOf(s, p.name);
  const runningNow = e.state === 'running';
  const answers = e.answers.length ? `  ${e.answers.join(' ')}` : '';
  const title = `┌─ ${p.name}  ${stateText(e)}${answers}  git ${p.gitChanged} changed `;
  const top = (title.length > w - 1 ? title.slice(0, w - 1) : title.padEnd(w - 1, '─')) + '┐';
  const fixed: Row[] = [];
  if (runningNow) for (const l of (links.get(p.name)?.links ?? []).slice(0, 2)) fixed.push(line(l, inner, 'cyan'));
  const agent = p.name.startsWith('agent:');
  const manage = p.name.endsWith(':sh') ? (runningNow ? `Ctrl+C stops it | logs ${p.name}` : `logs ${p.name}`) : agent ? `stop ${p.name} | logs ${p.name} | send ${p.name} <number> (answers its question)` : runningNow ? `stop | restart | rebuild | logs${p.reload ? ' | reload' : ''}` : 'start | rebuild | logs';
  // A project with declared services lists them at its left, and has a bar that stays whichever is open.
  const sv = runningNowOrNot(p.name) ? svcOf?.(p.name) : undefined;
  const sp: ServicePanel | undefined = sv ? servicePanel(sv.defs, runningNow, sv.probe, e.tail, sv.want, inner, e.state === 'exited' && e.exitCode ? `exit ${e.exitCode}` : undefined) : undefined;
  if (sp) fixed.push(...sp.bar.map((b) => line(b, inner, b.startsWith('!') ? 'yellow' : 'gray')));
  const tail: Row[] = [line(manage, inner, 'gray')];
  const t = tasks.get(p.name) ?? [];
  if (t.length) tail.push(line(`tasks: ${t.join(' ')}   (task ${p.name} <name>)`, inner, 'darkgray'));
  const fix = hintsFor(e);
  const hints = fix.length ? [line(`fix:  ${fixLine(fix)}`, inner, 'yellow')] : [];
  tail.unshift(...(e.note ? [line(e.note, inner, 'yellow')] : []), ...hints);
  while (h - 2 - fixed.length - tail.length < 1 && tail.length > 1) tail.pop();
  while (h - 2 - fixed.length - tail.length < 1 && fixed.length) fixed.pop();
  const logRows = Math.max(0, h - 2 - fixed.length - tail.length);
  // Scrolled back, one row says where the view is; the output itself stays in the panel.
  const room = back ? Math.max(0, logRows - 1) : logRows;
  drawn?.(room || 1);
  const view = back?.show(room, inner);
  const own = sp ? sp.lines : e.tail;
  const shown = view ? view.lines.slice(0, room) : wrapping() ? wrapTail(own, inner, logRows) : own.slice(-logRows);
  const out: Row[] = [[{ t: top, c: color }], ...fixed];
  if (view) out.push(line(view.status, inner, 'yellow'));
  else {
    // An empty box says why it is empty and what fills it, instead of a frame with nothing in it.
    const hint = !shown.length && logRows >= 3 && !agent && !p.name.endsWith(':sh')
      ? (runningNow ? 'Running; nothing printed yet.' : e.state === 'stopped' ? `Not running. Type start (or click it below) and its output appears here.` : '')
      : '';
    for (let i = shown.length; i < logRows; i++) out.push(line(hint && i === Math.floor(logRows / 2) ? centre(hint, inner) : '', inner, 'darkgray'));
  }
  for (const l of shown) out.push(line(l, inner, levelColor(l)));
  if (view) for (let i = shown.length; i < room; i++) out.push(line('', inner, 'darkgray'));
  out.push(...tail, [{ t: '└' + '─'.repeat(w - 2) + '┘', c: color }]);
  return out;
}

/** Only a project the user runs has services; an agent task or a shell tab is one stream. */
const runningNowOrNot = (name: string): boolean => !name.includes(':');

/** Text set in the middle of a row of the given width. */
const centre = (text: string, width: number): string => ' '.repeat(Math.max(0, Math.floor((width - text.length) / 2))) + text;

function line(text: string, inner: number, c: Color): Row {
  return [{ t: '│ ', c: 'darkgray' }, { t: cell(text, inner), c }, { t: ' │', c: 'darkgray' }];
}
