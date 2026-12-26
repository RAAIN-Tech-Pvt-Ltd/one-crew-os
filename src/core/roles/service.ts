/**
 * The role service both windows call: the `role` and `inbox` commands in the terminal and the web pages (ADR 0009).
 * Every read and write a page offers is a function here, so the two cannot drift apart.
 */
import { saveScript } from '../qa/script.ts';
import { startRework } from '../qa/start.ts';
import { send } from '../delivery/send.ts';
import { dataHome } from '../paths.ts';
import { BUILT_IN } from './builtin.ts';
import { documentText, writeRepoDoc } from './documents.ts';
import { DEFAULT_MAPPING, fileIssue, ghApi, issueBody, type GitHubApi } from './github.ts';
import { behindNote, LOCAL_SOURCES, loadPacks, OUTPUTS, readSettings, writeSettings, SOURCES, unconnected, type Loaded, type RoleSettings } from './pack.ts';
import { approve, inbox, ISSUE_TYPES, limitsView, markRead, reject, RoleStore, sendBack, type Answerer, type Deliver, type Finding, type IssueType, type Item, type RunLog } from './store.ts';
import { authorities } from '../company/decisions.ts';
import { AUDITOR, employees, hasRegistry, deciding } from '../company/people.ts';
import { words } from '../company/preferences.ts';
import { withhold } from '../knowledge/index.ts';
import { proveActor } from '../company/signin-rule.ts';
import { answerMessage, messageLines } from '../messages/messages.ts';
import { ACTION, approvePost, askForChange, preview as postPreview, rejectPost, type Desk } from '../social/approval.ts';
import { SocialStore } from '../social/store.ts';
import { setupOf, UNBUILT, type Setup } from './ready.ts';
import { spendByRole, syncSchedule, type RoleSpend } from './triggers.ts';

/** Where the roles live. `builtIn` replaces the shipped assistants, for tests of a newer built-in. */
export interface Where { root: string; home?: string; builtIn?: readonly string[] }

export const packsAt = (w: Where): Loaded => loadPacks(w.root, w.home ?? dataHome(), w.builtIn ?? BUILT_IN);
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
  events: string[];
  state: 'on' | 'off' | 'needs';
  needs: string[];
  /** What one form gives it; absent when it has everything. */
  setup?: Setup;
  /** The company's own words for it, and what it works with, where it runs through an agent. */
  custom?: Custom;
  /** A team's copy whose built-in is newer, said in words (issue 280). */
  behind?: string;
}

export function roleRows(w: Where): { roles: RoleRow[]; refused: Loaded['refused']; limits: ReturnType<typeof limitsView> } {
  const loaded = packsAt(w);
  const settings = readSettings(w.root);
  return {
    roles: loaded.packs.map((p) => {
      const needs = unconnected(p, settings);
      const behind = behindNote(p), setup = setupOf(p, settings);
      return { name: p.name, title: p.title, description: p.description, origin: p.origin, runner: p.runner === 'agent' ? 'agent' : 'reader', cadence: p.cadence ?? 'on demand', events: p.events, state: needs.length ? 'needs' : settings.enabled.includes(p.name) ? 'on' : 'off', needs, ...(p.runner === 'agent' ? { custom: { ...(settings.instructions?.[p.name] ? { instructions: settings.instructions[p.name] } : {}), ...settings.agents?.[p.name] } } : {}), ...(behind ? { behind } : {}), ...(setup.connect.length || setup.unbuilt.length || setup.ask.length ? { setup } : {}) };
    }),
    refused: loaded.refused,
    // The limits in force for every role, and the ones the company changed (issue 284).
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

/** What approving would write, line by line, without writing it. */
export function preview(settings: RoleSettings, f: Finding | undefined): string[] {
  if (!f?.proposal) return [];
  if (f.proposal.output === 'qa-script') return [`would write ${f.proposal.sections?.file} in this repository`, '', f.proposal.sections?.text ?? ''];
  if (f.proposal.output === 'agent-rework') return [`would let an agent change the branch of pull request #${f.proposal.sections?.pull} and test it again`, '', f.proposal.sections?.text ?? ''];
  if (f.proposal.output === 'repo-doc') return [f.output ? `would update the document in ${f.output.ref}` : `would open a draft pull request in ${f.proposal.repo}: ${f.proposal.title}`, '', documentText(f)];
  if (f.proposal.output !== 'github-issue') return [`would send to ${f.proposal.output}: ${f.proposal.title}`];
  const map = (f.proposal.repo && settings.issues?.[f.proposal.repo]) || DEFAULT_MAPPING;
  return [f.output ? `would comment on ${f.output.ref}` : `would file ${f.proposal.type ? `${/^[aeiou]/.test(f.proposal.type) ? 'an' : 'a'} ${f.proposal.type} ` : ''}in ${f.proposal.repo}: ${f.proposal.title}`, ...(f.output ? [] : ['', issueBody(f, map)])];
}

/** Where an approved proposal goes: a GitHub issue, or a document in a repository as a draft pull request. */
export function deliverer(w: Where, api: GitHubApi = ghApi): Deliver {
  return async (x) => {
    const settings = readSettings(w.root);
    const out = x.proposal?.output;
    if (out === 'qa-script') { const { file = '', text = '' } = x.proposal!.sections ?? {}; saveScript(w.root, file, text); return { ref: file, note: `wrote ${file}` }; }
    if (out === 'agent-rework') { const n = Number(x.proposal!.sections?.pull); return { ref: `#${n}`, note: await startRework(w.root, n, w.home ? { home: w.home } : {}) }; }
    if (out === 'drive-doc') throw new Error('assistants cannot write documents to Google Drive yet, so the finding stays in the Inbox');
    if (out !== 'github-issue' && out !== 'repo-doc') throw new Error(`the ${out} output is not built yet; the finding stays in the Inbox`);
    if (!settings.connections.includes(out)) throw new Error(`${out} is not connected here: onecrew role connect ${out}`);
    if (out === 'github-issue') return fileIssue(api, x, (x.proposal!.repo && settings.issues?.[x.proposal!.repo]) || DEFAULT_MAPPING);
    const folder = packsAt(w).packs.find((p) => p.name === x.role)?.folders['repo-doc'];
    if (!folder) throw new Error(`the ${x.role} role names no folder for repo-doc; its pack sets folders: repo-doc`);
    return writeRepoDoc(api, x, folder);
  };
}

export interface InboxEntry extends Item {
  finding?: Pick<Finding, 'id' | 'detail' | 'evidence' | 'confidence' | 'seen' | 'status'>;
  /** The issue that is proposed; its kind and title can be changed before it is filed. */
  issue?: { type?: string; title: string };
  /** What approving would write; empty when there is nothing to approve. */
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
    return { ...it, ...(own ? { owners: own } : {}), ...(f ? { finding: { id: f.id, detail: f.detail, evidence: f.evidence, confidence: f.confidence, seen: f.seen, status: f.status }, ...(f.proposal?.output === 'github-issue' && !f.output ? { issue: { ...(f.proposal.type ? { type: f.proposal.type } : {}), title: f.proposal.title } } : {}) } : {}), wouldWrite: it.post ? postLines(it.post) : it.message ? messageLines(w, it.message) : it.kind === 'review' ? preview(settings, f) : [] };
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

export type InboxAnswer = 'approve' | 'reject' | 'return' | 'done' | 'ignore';

/** One answer to one Inbox item: the same call the `inbox` command makes. */
/** Who says they are answering: an employee id, and the authority profile they state when there is no registry. */
export interface Answering { id: string; authority?: string }

/** The profiles that answer this role's Inbox items, from `role-<name>` in the company's authority file; undefined when anyone may. */
export const ownersOf = (root: string, role: string): string[] | undefined => authorities(root).table[`role-${role}`];

/**
 * Who answers an item (ADR 0014). A note to a role is the role's to read. A person's item from a role that has owners is
 * answered only by someone with one of the owner profiles: with an employee registry the profile comes from the registry,
 * never from what the caller states, and without one the stated profile is what is checked, as for company decisions.
 * A role with no owners takes any person's answer, and records who when they say.
 */
export function answerer(root: string, it: Item, who?: Answering): Answerer | undefined {
  if (it.to) return undefined;
  // An auditor reads the Inbox's record and never answers it (ADR 0013), whatever the role's owners.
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
export const IGNORED = 'ignored: nothing to do about it now';

export async function answerItem(w: Where, id: string, answer: InboxAnswer, o: { reason?: string; api?: GitHubApi; now?: number; as?: Answering; via?: string; /** What a person changed in the proposed issue before it is filed. */ issue?: { type?: string; title?: string } } = {}): Promise<Item> {
  // Ignoring needs no reason: it is a rejection that says so, and the matter comes back only if it gets worse.
  if (answer === 'ignore') return answerItem(w, id, 'reject', { ...o, reason: o.reason?.trim() || IGNORED });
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
  if (answer === 'approve' && o.issue && it.findingId) reword(st, it.findingId, o.issue);
  const done = answer === 'approve' ? await approve(st, id, deliverer(w, o.api), o.now, who) : answer === 'reject' ? reject(st, id, o.reason ?? '', o.now, who) : sendBack(st, id, o.reason ?? '', o.now, who);
  if (!it.to) tellDecided(w, done, answer, who, o.now);
  return done;
}

/** Changes the kind and the title of a proposed issue; everything else in it is what was found. */
function reword(st: RoleStore, findingId: string, issue: { type?: string; title?: string }): void {
  const s = st.load(), f = s.findings.find((x) => x.id === findingId), title = issue.title?.replace(/\s+/g, ' ').trim();
  if (!f?.proposal || f.proposal.output !== 'github-issue' || f.output) return;
  if (issue.type !== undefined && !(ISSUE_TYPES as readonly string[]).includes(issue.type)) throw new Error(`an issue is one of: ${ISSUE_TYPES.join(', ')}`);
  f.proposal = { ...f.proposal, ...(issue.type ? { type: issue.type as IssueType } : {}), ...(title ? { title: title.slice(0, 200) } : {}) };
  st.save(s);
}

/** An answer to a post's item. Reading it is no answer: a post is approved, changed or rejected. */
function answerPost(w: Where, it: Item, answer: Exclude<InboxAnswer, 'ignore'>, o: { reason?: string; api?: GitHubApi; now?: number; as?: Answering; via?: string }): Item {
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
 * Tells the delivery rules that a person decided an Inbox item (issue 279): its id, title, the answer and who answered,
 * as the owner check recorded them. Never the reason, the detail or the evidence; the Inbox stays the record.
 */
function tellDecided(w: Where, it: Item, answer: keyof typeof DECIDED, who: Answerer | undefined, now = Date.now()): void {
  const by = who ? `${who.by}${who.authority ? ` as ${who.authority}` : ''}` : 'a person';
  send(w.root, { key: `decided:${it.id}`, version: answer, source: it.role, kind: 'decided', severity: it.severity, title: `${it.id} ${DECIDED[answer]} by ${by}: ${it.title}` }, { ...(w.home ? { home: w.home } : {}), now });
}
