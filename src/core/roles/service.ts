/**
 * The role service both windows call: the `role` and `inbox` commands in the terminal and the web pages.
 * Every read and write a page offers is a function here, so the two cannot drift apart.
 */
import { saveScript } from '../qa/script.ts';
import { startRework } from '../qa/start.ts';
import { send } from '../delivery/send.ts';
import { dataHome } from '../paths.ts';
import { BUILT_IN } from './builtin.ts';
import { ghApi, type GitHubApi } from './github.ts';
import { draftOf, findingOf, isDraft, make, OUTPUT_OF, promise, settled, type Draft, type Hands } from './make.ts';
import { behindNote, LOCAL_SOURCES, loadPacks, OUTPUTS, readSettings, writeSettings, SOURCES, unconnected, type Loaded, type RoleSettings } from './pack.ts';
import { approve, inbox, limitsView, markRead, reject, RoleStore, sendBack, type Answerer, type Finding, type Item, type RunLog, pause, resume } from './store.ts';
import { PAUSE_SCOPES, pauseChoices, pauseLength, pauseWords, type PauseScope } from './pause.ts';
import { authorities } from '../company/decisions.ts';
import { AUDITOR, employees, hasRegistry, deciding } from '../company/people.ts';
import { signedInEmployee } from '../company/github-org.ts';
import { words } from '../company/preferences.ts';
import { withhold } from '../knowledge/index.ts';
import { parseCadence } from '../schedule/schedule.ts';
import { proveActor } from '../company/signin-rule.ts';
import { answerMessage, messageLines } from '../messages/messages.ts';
import { companyHands } from '../results/places.ts';
import { ACTION, approvePost, askForChange, preview as postPreview, rejectPost, type Desk } from '../social/approval.ts';
import { SocialStore } from '../social/store.ts';
import { setupOf, UNBUILT, type Setup } from './ready.ts';
import { spendByRole, syncSchedule, type RoleSpend } from './triggers.ts';

/** Where the roles live. `builtIn` replaces the shipped assistants, for tests of a newer built-in. */
export interface Where { root: string; home?: string; builtIn?: readonly string[] }

export const MANUAL = 'manual';
/** Every assistant, with the time the company chose for it in place of its own, so whatever starts them reads one time. */
export function packsAt(w: Where): Loaded {
  const loaded = loadPacks(w.root, w.home ?? dataHome(), w.builtIn ?? BUILT_IN), at = readSettings(w.root).schedules ?? {};
  return { ...loaded, packs: loaded.packs.map((p) => {
    const mine = at[p.name];
    if (!mine) return p;
    const { cadence, ...rest } = p;
    return { ...rest, usual: cadence ?? MANUAL, ...(mine === MANUAL ? {} : { cadence: mine }) };
  }) };
}
/** Chooses when an assistant runs; `usual` goes back to its own time. */
export function scheduleRole(w: Where, name: string, at: string): string {
  const pack = packsAt(w).packs.find((p) => p.name === name), when = at.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!pack) throw new Error(`no role '${name}'; onecrew role list shows them`);
  if (!['usual', MANUAL].includes(when) && parseCadence(when).kind === 'once') throw new Error('an assistant runs again and again: choose hours, days, weeks or months');
  const s = readSettings(w.root), rest = Object.fromEntries(Object.entries(s.schedules ?? {}).filter(([k]) => k !== name)), own = pack.usual ?? pack.cadence ?? MANUAL;
  writeSettings(w.root, { ...s, schedules: { ...rest, ...(when === 'usual' || when === own ? {} : { [name]: when }) } });
  const next = packsAt(w), now = next.packs.find((p) => p.name === name)!;
  syncSchedule(w.root, next.packs, readSettings(w.root));
  return `${pack.title} runs ${now.cadence ?? 'only when somebody asks it to'}${now.usual ? '' : ', its usual time'}.`;
}
export const storeAt = (w: Where): RoleStore => new RoleStore(w.root, w.home);

/** What GitHub reaches through the person's own sign-in, named when it is connected. */
const GITHUB = ['github-issue', 'repo-doc', 'ci', 'pull-requests', 'issues', 'releases', 'dependency-alerts'];
/** Always there, so never offered as something to connect. */
const BUILT_IN_ENDS = [...LOCAL_SOURCES, 'inbox', 'qa-script', 'agent-rework'];

export interface RoleRow {
  name: string;
  title: string;
  description: string;
  origin: string;
  runner: 'agent' | 'reader';
  cadence: string;
  /** Its own time, where the company chose another. */
  usual?: string;
  events: string[];
  state: 'on' | 'off' | 'needs';
  needs: string[];
  /** What one form gives it; absent when it has everything. */
  setup?: Setup;
  /** The company's own words for it, and what it works with, where it runs through an agent. */
  custom?: Custom;
  /** A team's copy whose built-in is newer, said in words. */
  behind?: string;
}

export function roleRows(w: Where): { roles: RoleRow[]; refused: Loaded['refused']; limits: ReturnType<typeof limitsView> } {
  const loaded = packsAt(w);
  const settings = readSettings(w.root);
  return {
    roles: loaded.packs.map((p) => {
      const needs = unconnected(p, settings);
      const behind = behindNote(p), setup = setupOf(p, settings);
      return { name: p.name, title: p.title, description: p.description, origin: p.origin, runner: p.runner === 'agent' ? 'agent' : 'reader', cadence: p.cadence ?? 'on demand', ...(p.usual ? { usual: p.usual } : {}), events: p.events, state: needs.length ? 'needs' : settings.enabled.includes(p.name) ? 'on' : 'off', needs, ...(p.runner === 'agent' ? { custom: { ...(settings.instructions?.[p.name] ? { instructions: settings.instructions[p.name] } : {}), ...settings.agents?.[p.name] } } : {}), ...(behind ? { behind } : {}), ...(setup.connect.length || setup.unbuilt.length || setup.ask.length ? { setup } : {}) };
    }),
    refused: loaded.refused,
    // The limits in force for every role, and the ones the company changed.
    limits: limitsView(settings),
  };
}

export interface ConnectionRow { name: string; kind: 'source' | 'output'; connected: boolean; viaGitHub: boolean; /** False when connecting it does nothing yet. */ built: boolean; usedBy: string[] }

/** Each source and output a role may need, whether it is connected here, and which roles use it. */
export function connectionRows(w: Where): ConnectionRow[] {
  const settings = readSettings(w.root);
  const packs = packsAt(w).packs;
  const row = (name: string, kind: ConnectionRow['kind']): ConnectionRow => ({
    name, kind, connected: settings.connections.includes(name), viaGitHub: GITHUB.includes(name), built: !UNBUILT.includes(name),
    usedBy: packs.filter((p) => (kind === 'source' ? (p.sources as string[]) : (p.outputs as string[])).includes(name)).map((p) => p.name),
  });
  return [...SOURCES.filter((s) => !BUILT_IN_ENDS.includes(s)).map((s) => row(s, 'source')), ...OUTPUTS.filter((o) => !BUILT_IN_ENDS.includes(o)).map((o) => row(o, 'output'))];
}

export const connectable = (name: string): boolean => [...SOURCES, ...OUTPUTS].includes(name as never) && !BUILT_IN_ENDS.includes(name);

/** Connects or disconnects one source or output; returns what to tell the person. */
export function setConnection(root: string, name: string, on: boolean): string {
  if (!connectable(name)) throw new Error(`'${name}' is not something a role connects to`);
  const v = readSettings(root);
  v.connections = on ? [...new Set([...v.connections, name])] : v.connections.filter((c) => c !== name);
  writeSettings(root, v);
  if (on && UNBUILT.includes(name)) return `${name} is noted, but nothing reads or writes it yet: it is not built in this version.`;
  return on ? `${name} is connected for the roles here.${GITHUB.includes(name) ? ' GitHub is reached with your own sign-in (gh auth login).' : ''}` : `${name} is disconnected; roles that need it stop until it is back.`;
}

/** The GitHub repositories the assistants read, as owner/name; an empty list means none. */
export function setRepositories(root: string, list: string[]): string {
  const repos = [...new Set(list.map((r) => r.trim()).filter(Boolean))];
  for (const r of repos) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`'${r}' is not owner/name`);
  writeSettings(root, { ...readSettings(root), repositories: repos });
  return repos.length ? `The assistants read ${repos.join(', ')}.` : 'The assistants read no repository.';
}

/** Switches a role on (scheduled at its cadence) or off (its job removed, its findings kept). */
export function switchRole(w: Where, name: string, on: boolean): string {
  const loaded = packsAt(w);
  const pack = loaded.packs.find((p) => p.name === name);
  if (!pack) throw new Error(`no role '${name}'; onecrew role list shows them`);
  const settings = readSettings(w.root);
  const missing = unconnected(pack, settings);
  if (on && missing.length) throw new Error(`${name} is not switched on: it ${missing.join('; ')}. Connect what it needs and switch it on in one step: onecrew role on ${name} --connect`);
  const enabled = on ? [...new Set([...settings.enabled, name])] : settings.enabled.filter((e) => e !== name);
  const sync = syncSchedule(w.root, loaded.packs, { ...settings, enabled });
  writeSettings(w.root, { ...settings, enabled });
  const jobs = [...sync.added.map((j) => `scheduled ${j}`), ...sync.removed.map((j) => `removed ${j}`)].join(', ');
  return on ? `${name} is on${pack.cadence ? `, ${pack.cadence}` : ''}${pack.events.length ? ` and on ${pack.events.join(', ')}` : ''}.${jobs ? ` Schedule: ${jobs}.` : ''}` : `${name} is off; its findings stay in the Inbox.${jobs ? ` Schedule: ${jobs}.` : ''}`;
}

export interface Custom { instructions?: string; account?: string; model?: string; effort?: string }
/** The company's own words for an assistant, and what it works with. An empty answer goes back to how it came. */
export function customizeRole(w: Where, name: string, c: Custom, accounts: readonly { id: string }[]): string {
  const pack = packsAt(w).packs.find((p) => p.name === name);
  if (!pack) throw new Error(`no role '${name}'; onecrew role list shows them`);
  if (pack.runner !== 'agent') throw new Error(`${pack.title} is worked out by OneCrew OS itself, with no agent to instruct`);
  const said = words(c.instructions, 'the instructions'), account = c.account?.trim(), model = c.model?.trim(), effort = c.effort?.trim();
  if (account && !accounts.some((a) => a.id === account)) throw new Error(`${account} is not a connected account here`);
  if (model && !/^[\w][\w.:/@[\]-]{0,99}$/.test(model)) throw new Error(`'${model}' is not a model name`);
  if (model && !account) throw new Error('choose the account the model runs on');
  if (effort && !['low', 'medium', 'high'].includes(effort)) throw new Error('thinking is low, medium or high');
  if (withhold(said).count) throw new Error('that looks like a secret; the instructions are saved in the company repository');
  const s = readSettings(w.root), without = <T>(all: Record<string, T> | undefined): Record<string, T> => Object.fromEntries(Object.entries(all ?? {}).filter(([k]) => k !== name));
  const uses = { ...(account ? { account } : {}), ...(model ? { model } : {}), ...(effort ? { effort: effort as 'low' } : {}) };
  writeSettings(w.root, {
    ...s,
    ...(c.instructions !== undefined ? { instructions: { ...without(s.instructions), ...(said ? { [name]: said } : {}) } } : {}),
    ...(c.account !== undefined || c.model !== undefined || c.effort !== undefined ? { agents: { ...without(s.agents), ...(Object.keys(uses).length ? { [name]: uses } : {}) } } : {}),
  });
  return `${pack.title} is changed. Its next run works this way.`;
}

const RUNNER = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Says what a runner has connected for itself; a role is moved there only if the runner has what the role uses. */
export function connectRunner(root: string, runner: string, name: string, on: boolean): string {
  if (!RUNNER.test(runner)) throw new Error('a runner name is lowercase letters, digits and dashes');
  if (!connectable(name)) throw new Error(`'${name}' is not something a role connects to`);
  const v = readSettings(root);
  const had = v.runners?.[runner] ?? [];
  v.runners = { ...v.runners, [runner]: on ? [...new Set([...had, name])] : had.filter((c) => c !== name) };
  writeSettings(root, v);
  return on ? `the runner ${runner} has ${name} connected; its secrets stay on that runner.` : `the runner ${runner} no longer has ${name}.`;
}

/**
 * Moves a role to a runner (`here` brings it back to this computer). Refused when the runner lacks a connection the role
 * uses, because the role would then fail every run there. The role's job carries the runner, so only that runner runs it.
 */
export function placeRole(w: Where, name: string, runner: string): string {
  const loaded = packsAt(w);
  const pack = loaded.packs.find((p) => p.name === name);
  if (!pack) throw new Error(`no role '${name}'; onecrew role list shows them`);
  const settings = readSettings(w.root);
  const placement = { ...settings.placement };
  if (runner === 'here') delete placement[name];
  else {
    if (!RUNNER.test(runner)) throw new Error('a runner name is lowercase letters, digits and dashes');
    const has = new Set([...BUILT_IN_ENDS, ...(settings.runners?.[runner] ?? [])]);
    const lacks = [...pack.sources, ...pack.outputs].filter((c) => !has.has(c));
    if (lacks.length) throw new Error(`${name} cannot run on ${runner}: the runner does not have ${lacks.join(', ')}. Say what it has with onecrew role connect <name> --runner ${runner}`);
    placement[name] = runner;
  }
  const sync = syncSchedule(w.root, loaded.packs, { ...settings, placement });
  writeSettings(w.root, { ...settings, placement });
  return `${name} runs ${runner === 'here' ? 'on this computer' : `on the runner ${runner}`}${settings.enabled.includes(name) ? '' : ' once it is on'}.${sync.added.length ? ` Schedule: scheduled ${sync.added.join(', ')}.` : ''} Bring its findings here with onecrew role import <file> from onecrew role export on the runner.`;
}

/** What approving does, in one line, then what is written, without writing it. */
export function preview(settings: RoleSettings, f: Finding | undefined): string[] {
  const p = f?.proposal;
  if (!p) return [];
  if (p.output === 'qa-script') return [`Writes ${p.sections?.file} in this repository`, '', p.sections?.text ?? ''];
  if (p.output === 'agent-rework') return [`Lets an agent change the branch of pull request #${p.sections?.pull} and tests it again`, '', p.sections?.text ?? ''];
  const d = draftOf({ title: f.title } as Item, f, settings);
  return [promise(d, f), '', d.text];
}

/** What a person asks to be made, and through whom: `api` for GitHub, `me` for the Drive folders and chat apps of an employee. */
export interface MakeOptions { change?: Partial<Record<keyof Draft, unknown>>; api?: GitHubApi; me?: string; hands?: Partial<Hands>; /** Whether this person may write to a repository; it throws when not. */ mayWrite?: (repo: string) => void }

function handsOf(w: Where, o: MakeOptions): Hands {
  const api = o.api ?? ghApi, home = w.home ?? dataHome();
  const who = (): string | undefined => { if (o.me) return o.me; if (!hasRegistry(w.root)) return undefined; try { return signedInEmployee(w.root, api).employee.id; } catch { return undefined; } };
  const theirs = (): Pick<Hands, 'drive' | 'chat'> => companyHands({ root: w.root, home, who: who() });
  return { api, drive: (...a) => theirs().drive(...a), chat: (...a) => theirs().chat(...a), ...o.hands };
}

/** Approving one item: a test script and an agent's rework go their own way, everything else is made as the draft says. */
async function carryOut(w: Where, it: Item, who: Answerer | undefined, now: number | undefined, o: MakeOptions): Promise<Item> {
  const st = storeAt(w), settings = readSettings(w.root), f = st.findings().find((x) => x.id === it.findingId), out = f?.proposal?.output;
  if (f && (out === 'qa-script' || out === 'agent-rework') && !o.change?.to) return approve(st, it.id, async (x) => {
    const { file = '', text = '', pull } = x.proposal!.sections ?? {};
    if (out === 'qa-script') { saveScript(w.root, file, text); return { ref: file, note: `Wrote ${file}` }; }
    return { ref: `#${pull}`, note: await startRework(w.root, Number(pull), w.home ? { home: w.home } : {}) };
  }, now, who);
  if (!isDraft(out) && !o.change?.to) return approve(st, it.id, () => { throw new Error('it proposes nothing to make'); }, now, who);
  const d = settled(draftOf(it, f, settings), o.change ?? {});
  if (d.repo && (d.to === 'issue' || d.to === 'document')) o.mayWrite?.(d.repo);
  const folder = packsAt(w).packs.find((p) => p.name === it.role)?.folders['repo-doc'];
  return approve(st, it.id, (x) => make(d, x, handsOf(w, o), { settings, ...(folder ? { folder } : {}) }), now, who, { output: OUTPUT_OF[d.to], of: findingOf });
}

export interface InboxEntry extends Item {
  finding?: Pick<Finding, 'id' | 'detail' | 'evidence' | 'confidence' | 'seen' | 'status'>;
  /** What can be made of it, as its assistant proposed it or with what the item says; every part can be changed first. */
  draft?: Draft;
  /** Its assistant proposed that draft. */
  proposed?: boolean;
  /** The issue or document made of it before, which gets a comment or an update instead of a second one. */
  again?: string;
  /** What of it can be paused, narrowest first. */
  pause?: { scope: PauseScope; words: string }[];
  /** What approving does and writes; empty when there is nothing to approve. */
  wouldWrite: string[];
  /** The authority profiles that answer it, when its role has owners. */
  owners?: string[];
}

/** The Inbox with each item's finding and what approving it would write, as the web page shows it; with `role`, the notes sent to that role. */
export function inboxEntries(w: Where, all = false, role?: string): InboxEntry[] {
  const st = storeAt(w);
  const settings = readSettings(w.root);
  const findings = st.findings();
  const table = authorities(w.root).table;
  const open = inbox(st, all, role);
  const posts = open.some((i) => i.post) ? new SocialStore(w.root, w.home) : undefined;
  const postLines = (id: string): string[] => { try { return postPreview(w.root, posts!.post(id)); } catch { return []; } };
  try {
  return open.map((it) => {
    const f = findings.find((x) => x.id === it.findingId);
    // A post is answered by whoever may speak for the company, whichever role's item it is.
    const own = it.to ? undefined : it.post ? (hasRegistry(w.root) ? table[ACTION] : undefined) : table[`role-${it.role}`];
    const pauses = pauseChoices(it, f);
    return { ...it, ...(pauses.length ? { pause: pauses } : {}), ...(own ? { owners: own } : {}), ...(f ? { finding: { id: f.id, detail: f.detail, evidence: f.evidence, confidence: f.confidence, seen: f.seen, status: f.status }, ...(f.output && isDraft(f.output.kind) ? { again: f.output.ref } : {}) } : {}), ...(it.post || it.message || it.to ? {} : { draft: draftOf(it, f, settings), ...(it.kind === 'review' && isDraft(f?.proposal?.output) ? { proposed: true } : {}) }), wouldWrite: it.post ? postLines(it.post) : it.message ? messageLines(w, it.message) : it.kind === 'review' ? preview(settings, f) : [] };
  });
  } finally { posts?.close(); }
}

/** Briefings: what the roles reported, newest first, read or not. */
export function briefings(w: Where, most = 50): Item[] {
  return storeAt(w).items().filter((i) => i.kind === 'notify' && !i.findingId && !i.to).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, most);
}

/** This month's spend and outcomes per role. */
export function roleSpend(w: Where, now = Date.now()): RoleSpend[] { return spendByRole(storeAt(w), packsAt(w).packs, now); }

/** The role runs, newest first. */
export function roleRuns(w: Where, most = 100): RunLog[] { return storeAt(w).runs().slice(-most).reverse(); }

export interface PauseView { id: string; words: string; at: number; held: number; by?: string; until?: number }
/** What is paused, the newest first. */
export const pausesView = (w: Where): PauseView[] => storeAt(w).pauses().map((p) => ({ id: p.id, words: pauseWords(p), at: p.at, held: p.held, ...(p.by ? { by: p.by } : {}), ...(p.until !== undefined ? { until: p.until } : {}) })).reverse();

const until = (at?: number): string => (at === undefined ? 'until you resume it' : `until ${new Date(at).toISOString().slice(0, 10)}`);

/** Pauses an item, or everything like it, for the person who may answer it. `length` is 3d, 1w, 2m or always. */
export function pauseItem(w: Where, id: string, o: { scope?: string; length?: string; now?: number; as?: Answering; api?: GitHubApi } = {}): string {
  const st = storeAt(w), it = st.items().find((i) => i.id === id), scope = o.scope ?? 'same';
  if (!it) throw new Error(`no Inbox item ${id}`);
  if (!(PAUSE_SCOPES as readonly string[]).includes(scope)) throw new Error(`choose what to pause: ${PAUSE_SCOPES.join(', ')}`);
  const who = answerer(w.root, it, o.as ? { ...o.as, id: proveActor(w.root, o.as.id, o.api ?? ghApi)! } : undefined);
  const r = pause(st, id, { scope: scope as PauseScope, ms: pauseLength(o.length ?? '1w'), who, ...(o.now !== undefined ? { now: o.now } : {}) });
  return `Paused ${pauseWords(r.pause)} ${until(r.pause.until)}${r.held > 1 ? `; ${r.held} items left your Inbox` : ''}. It still comes through if it gets worse.`;
}

export function resumePause(w: Where, id: string): string {
  const r = resume(storeAt(w), id);
  return `Resumed ${pauseWords(r.pause)}${r.back ? `; ${r.back} item${r.back === 1 ? ' is' : 's are'} back in your Inbox` : ''}.`;
}

export type InboxAnswer = 'approve' | 'reject' | 'return' | 'done';

/** Who says they are answering: an employee id, and the authority profile they state when there is no registry. */
export interface Answering { id: string; authority?: string }

/** The profiles that answer this role's Inbox items, from `role-<name>` in the company's authority file; undefined when anyone may. */
export const ownersOf = (root: string, role: string): string[] | undefined => authorities(root).table[`role-${role}`];

/**
 * Who answers an item. A note to a role is the role's to read. A person's item from a role that has owners is
 * answered only by someone with one of the owner profiles: with an employee registry the profile comes from the registry,
 * never from what the caller states, and without one the stated profile is what is checked, as for company decisions.
 * A role with no owners takes any person's answer, and records who when they say.
 */
export function answerer(root: string, it: Item, who?: Answering): Answerer | undefined {
  if (it.to) return undefined;
  // An auditor reads the Inbox's record and never answers it, whatever the role's owners.
  const listed = who?.id && hasRegistry(root) ? employees(root).find((e) => e.id === who.id) : undefined;
  if ((listed ? listed.authority : who?.authority) === AUDITOR) throw new Error(`refused: ${who!.id} is an auditor; an auditor reads the Inbox and never answers it`);
  const needs = ownersOf(root, it.role);
  if (!needs) return who ? { by: who.id, ...(who.authority ? { authority: who.authority } : {}) } : undefined;
  if (!who?.id) throw new Error(`refused: ${it.role} matters are answered by ${needs.join(' or ')}; say who you are (--by <id>)`);
  const authority = hasRegistry(root) ? deciding(root, who.id).authority : who.authority;
  if (!authority || !needs.includes(authority)) throw new Error(`refused: ${it.role} matters are answered by ${needs.join(' or ')}; ${who.id} is ${authority ?? 'not stated'}`);
  return { by: who.id, authority };
}

/** The reason kept when a person ignores an item without giving one. */

/** One answer to one Inbox item: the same call the `inbox` command and the pages make. */
export async function answerItem(w: Where, id: string, answer: InboxAnswer, o: { reason?: string; now?: number; as?: Answering; via?: string } & MakeOptions = {}): Promise<Item> {
  const st = storeAt(w);
  const it = st.items().find((i) => i.id === id);
  if (!it) throw new Error(`no Inbox item ${id}`);
  if (it.post) return answerPost(w, it, answer, o);
  const who = answerer(w.root, it, o.as ? { ...o.as, id: proveActor(w.root, o.as.id, o.api ?? ghApi)! } : undefined);
  if (it.message && answer !== 'done') {
    const now = o.now;
    const done = await answerMessage({ ...w, ...(now !== undefined ? { now: () => now } : {}) }, it, answer === 'approve', { ...(who ? { who } : {}), ...(o.reason ? { reason: o.reason } : {}) });
    tellDecided(w, done, answer, who, now);
    return done;
  }
  if (answer === 'done') return markRead(st, id, o.now, who);
  const done = answer === 'approve' ? await carryOut(w, it, who, o.now, o) : answer === 'reject' ? reject(st, id, o.reason ?? '', o.now, who) : sendBack(st, id, o.reason ?? '', o.now, who);
  if (!it.to) tellDecided(w, done, answer, who, o.now);
  return done;
}

/** An answer to a post's item. Reading it is no answer: a post is approved, changed or rejected. */
function answerPost(w: Where, it: Item, answer: InboxAnswer, o: { reason?: string; api?: GitHubApi; now?: number; as?: Answering; via?: string }): Item {
  if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${it.id} is already ${it.status}`);
  if (answer === 'done') throw new Error(`${it.id} asks for an approval: approve it, send it back with what to change, or reject it`);
  const store = new SocialStore(w.root, w.home);
  try {
    const now = o.now ?? Date.now();
    const desk: Desk = { root: w.root, store, now: () => now, ...(w.home ? { home: w.home } : {}) };
    const who = o.as ? { ...o.as, id: proveActor(w.root, o.as.id, o.api ?? ghApi)! } : undefined;
    const a = { ...(who ? { who } : {}), via: o.via ?? 'the Inbox' };
    if (answer === 'approve') approvePost(desk, it.post!, a); else if (answer === 'reject') rejectPost(desk, it.post!, o.reason ?? '', a); else askForChange(desk, it.post!, o.reason ?? '', a);
    const done = storeAt(w).items().find((i) => i.id === it.id)!;
    tellDecided(w, done, answer, mayBe(done), now);
    return done;
  } finally { store.close(); }
}
const mayBe = (it: Item): Answerer | undefined => (it.by ? { by: it.by, ...(it.authority ? { authority: it.authority } : {}) } : undefined);

const DECIDED = { approve: 'approved', reject: 'rejected', return: 'sent back' } as const;

/**
 * Tells the delivery rules that a person decided an Inbox item: its id, title, the answer and who answered,
 * as the owner check recorded them. Never the reason, the detail or the evidence; the Inbox stays the record.
 */
function tellDecided(w: Where, it: Item, answer: keyof typeof DECIDED, who: Answerer | undefined, now = Date.now()): void {
  const by = who ? `${who.by}${who.authority ? ` as ${who.authority}` : ''}` : 'a person';
  send(w.root, { key: `decided:${it.id}`, version: answer, source: it.role, kind: 'decided', severity: it.severity, title: `${it.id} ${DECIDED[answer]} by ${by}: ${it.title}` }, { ...(w.home ? { home: w.home } : {}), now });
}
