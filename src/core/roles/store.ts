/**
 * Findings and the Inbox. A role's run returns findings; each has a fingerprint (role, subject, kind), so a
 * repeat updates the open finding instead of adding one. Every new or changed finding puts one item in the Inbox: a
 * notify item for a briefing or a plain finding, a question when the role needs an answer, a review item when it
 * proposes an action. Approving a review item hands it to its output exactly once; rejecting it dismisses the finding,
 * and a dismissed finding stays dismissed unless it comes back more severe. The state is this computer's, beside the
 * workspace's other state, so evidence from private sources never lands in the repository.
 */
import { roleName } from './names.ts';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withLock } from '../lock.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { workspacePaths } from '../paths.ts';
import { ROLE_NAME, type Output, type Pack } from './pack.ts';
import { SEVERITIES, type Severity } from './severity.ts';
import { covers, pausable, pauseFor, pauseWords, type Pause, type PauseScope } from './pause.ts';

export { SEVERITIES, type Severity };
export const rank = (s: Severity): number => SEVERITIES.indexOf(s);

export interface Evidence { source: string; ref: string; /** The words the finding rests on, as read: untrusted text. */ quote?: string }
/** An action a role proposes for a finding. Sections fill the target's issue form; missing ones come from the finding. */
export const ISSUE_TYPES = ['bug', 'improvement', 'gap', 'feature', 'task'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
export interface Proposal { output: Output; /** What kind of issue it is, for a github-issue. */ type?: IssueType; repo?: string; title: string; sections?: Record<string, string> }

export interface Finding {
  id: string;
  fingerprint: string;
  role: string;
  subject: string;
  kind: string;
  title: string;
  detail: string;
  evidence: Evidence[];
  severity: Severity;
  confidence: number;
  status: 'new' | 'updated' | 'accepted' | 'dismissed' | 'done';
  firstSeen: number;
  lastSeen: number;
  seen: number;
  history: { at: number; change: string }[];
  proposal?: Proposal;
  /** Where an approved proposal went: the issue it filed, for later runs to comment on. */
  output?: { kind: Output; ref: string; url?: string };
  /** The roles it was sent to as a note. */
  to?: string[];
  /** The finding of another role this one answers. */
  re?: string;
  /** `roles`: it stays between roles. A person sees it once it matters (`significant`); absent means a person, as before. */
  level?: 'roles' | 'person';
}

export type ItemKind = 'notify' | 'question' | 'review';
export interface Item {
  id: string;
  kind: ItemKind;
  role: string;
  title: string;
  severity: Severity;
  findingId?: string;
  /** The company post it asks an approval for (src/core/social); its words and media are read from there. */
  post?: string;
  /** The message it asks a yes for (src/core/messages). */
  message?: string;
  /** A briefing's lines, or the question a role asks. */
  text?: string[];
  /** `paused`: held by a pause a person set (pause.ts), and open again when it ends. */
  status: 'open' | 'approving' | 'done' | 'rejected' | 'failed' | 'read' | 'paused';
  createdAt: number;
  updatedAt: number;
  reason?: string;
  /** What was made of it, or why that did not work. */
  result?: string;
  /** Where what was made of it is. */
  url?: string;
  /** The role a note is for. An item without one is for a person: that is the Inbox. */
  to?: string;
  /** Who answered it, and the authority profile they answered with when the role has owners. */
  by?: string;
  authority?: string;
}

/** The person answering an Inbox item, recorded on it. */
export interface Answerer { by: string; authority?: string }
const answeredBy = (who?: Answerer): Partial<Item> => (who ? { by: who.by, ...(who.authority ? { authority: who.authority } : {}) } : {});

export interface RunLog { at: number; role: string; trigger: string; outcome: 'ok' | 'failed' | 'refused'; reason?: string; findings: number; spent: number }

interface State { findings: Finding[]; items: Item[]; next: { F: number; I: number; P?: number }; pauses?: Pause[] }

/** An item nobody has answered: open, held back, or not sent. */
export const unanswered = (i: Pick<Item, 'status'>): boolean => i.status === 'open' || i.status === 'failed' || i.status === 'paused';

const heldBy = (s: State, i: Item): Pause | undefined => (pausable(i) ? s.pauses?.find((p) => covers(p, { finding: s.findings.find((f) => f.id === i.findingId), role: i.role, title: i.title, severity: i.severity })) : undefined);

/**
 * What a run returns. `brief` is a report's lines; `questions` need a person's answer. A finding goes to the roles in
 * `to` (or the pack's `reports-to`) and in `cc` as a note; `re` names the finding it answers; `escalate` sends it to a person as
 * well. `read` lists the notes the run was given and dealt with; `returned` sends a note back to its sender with a reason.
 */
export interface RawFinding { subject: string; kind: string; title: string; detail?: string; evidence: Evidence[]; severity: Severity; confidence?: number; proposal?: Proposal; to?: string[]; cc?: string[]; re?: string; escalate?: boolean }
export interface RunOutput { findings: RawFinding[]; brief?: string[]; questions?: string[]; read?: string[]; /** Notes sent back to the role that wrote them, with the reason. */ returned?: { note: string; reason: string }[] }

/** How short an agent role's output is kept, so a role writes a note, not a report. */
export const LIMITS = { title: 120, detail: 500, brief: 5, line: 200, questions: 3 } as const;

/**
 * Every number a role assistant is kept to: the length limits, how many decisions each roll-up lists and how many
 * company record lines the chief of staff report keeps. These are the defaults; `limits` in `.onecrew/roles.json`
 * changes any of them for the company.
 */
export const DEFAULT_LIMITS = { ...LIMITS, decisions: 5, digest: 4 } as const;
export type Limits = { -readonly [K in keyof typeof DEFAULT_LIMITS]: number };
export const LIMIT_KEYS = Object.keys(DEFAULT_LIMITS) as (keyof Limits)[];

/** The limits in force: the defaults, with each one `limits` in `.onecrew/roles.json` names replaced. A wrong entry refuses the whole setting, with the field named. */
export function limitsIn(settings: { limits?: unknown }): Limits {
  const own = settings.limits;
  if (own === undefined) return { ...DEFAULT_LIMITS };
  const problems: string[] = [];
  const out: Limits = { ...DEFAULT_LIMITS };
  if (!own || typeof own !== 'object' || Array.isArray(own)) problems.push(`'limits' must name limits with a whole number each, such as { "detail": 800 }`);
  else for (const [k, v] of Object.entries(own)) {
    if (!(LIMIT_KEYS as string[]).includes(k)) { problems.push(`'limits.${k}' is not a limit (${LIMIT_KEYS.join(', ')})`); continue; }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) { problems.push(`'limits.${k}' must be a whole number of 1 or more, not ${JSON.stringify(v)}`); continue; }
    out[k as keyof Limits] = v;
  }
  if (problems.length) throw new Error(`refused: .onecrew/roles.json has wrong limits, so nothing is checked against them:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  return out;
}

/** The limits in force and which ones the company changed, as `role show` and the web role page list them; a wrong setting is said, not hidden. */
export function limitsView(settings: { limits?: unknown }): { limits: Limits; changed: (keyof Limits)[] } | { error: string } {
  try {
    const limits = limitsIn(settings);
    return { limits, changed: LIMIT_KEYS.filter((k) => limits[k] !== DEFAULT_LIMITS[k]) };
  } catch (e) { return { error: (e as Error).message }; }
}

export const fingerprint = (role: string, subject: string, kind: string): string =>
  createHash('sha256').update(`${role}\n${subject.trim().toLowerCase()}\n${kind.trim().toLowerCase()}`).digest('hex').slice(0, 16);

/** The keys a run may return. Anything else, above all an attempt to change the pack, its connections or its autonomy, refuses the run. */
const ALLOWED = ['findings', 'brief', 'questions', 'read', 'returned'];

/** Every way a run's output breaks the schema, or none. */
export function check(output: unknown, pack: Pick<Pack, 'outputs' | 'autonomy'> & Partial<Pick<Pack, 'name' | 'runner'>>, roles?: readonly string[], limits: Limits = DEFAULT_LIMITS): string[] {
  const LIMITS = limits;
  if (!output || typeof output !== 'object' || Array.isArray(output)) return ['the output is not an object with findings'];
  const o = output as Record<string, unknown>;
  const errors: string[] = [];
  for (const k of Object.keys(o)) if (!ALLOWED.includes(k)) errors.push(`'${k}' is not something a run may return${['pack', 'autonomy', 'connections', 'settings', 'budget', 'outputs', 'sources'].includes(k) ? ': a run cannot change its own pack, connections or autonomy' : ''}`);
  if (!Array.isArray(o.findings)) errors.push("'findings' must be a list");
  for (const [n, f] of (Array.isArray(o.findings) ? o.findings : []).entries()) {
    const at = `finding ${n + 1}`;
    if (!f || typeof f !== 'object') { errors.push(`${at} is not an object`); continue; }
    const r = f as Record<string, unknown>;
    for (const k of ['subject', 'kind', 'title']) if (typeof r[k] !== 'string' || !(r[k] as string).trim()) errors.push(`${at}: '${k}' is required`);
    if (!(SEVERITIES as readonly string[]).includes(String(r.severity))) errors.push(`${at}: 'severity' must be ${SEVERITIES.join(', ')}`);
    if (r.confidence !== undefined && (typeof r.confidence !== 'number' || r.confidence < 0 || r.confidence > 1)) errors.push(`${at}: 'confidence' must be between 0 and 1`);
    const ev = r.evidence;
    if (!Array.isArray(ev) || !ev.length) errors.push(`${at}: a finding needs at least one piece of evidence`);
    else for (const e of ev as Record<string, unknown>[]) if (!e || typeof e.source !== 'string' || typeof e.ref !== 'string') errors.push(`${at}: each piece of evidence has a source and a ref`);
    for (const k of ['to', 'cc']) {
      const v = r[k];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !ROLE_NAME.test(x))) { errors.push(`${at}: '${k}' must be a list of role names`); continue; }
      for (const x of v as string[]) {
        if (x === pack.name) errors.push(`${at}: a role does not send a note to itself`);
        else if (roles && !roles.includes(x)) errors.push(`${at}: there is no role '${x}' to send it to`);
      }
    }
    if (r.re !== undefined && (typeof r.re !== 'string' || !/^F-\d+$/.test(r.re))) errors.push(`${at}: 're' names a finding, such as F-0012`);
    if (r.escalate !== undefined && typeof r.escalate !== 'boolean') errors.push(`${at}: 'escalate' is true or false`);
    if (pack.runner === 'agent') {
      if (typeof r.title === 'string' && r.title.length > LIMITS.title) errors.push(`${at}: the title is ${r.title.length} characters; keep it to ${LIMITS.title}`);
      if (typeof r.detail === 'string' && r.detail.length > LIMITS.detail) errors.push(`${at}: the detail is ${r.detail.length} characters; keep it to ${LIMITS.detail}`);
    }
    const p = r.proposal as Record<string, unknown> | undefined;
    if (p !== undefined) {
      if (!p || typeof p.title !== 'string' || typeof p.output !== 'string') errors.push(`${at}: a proposal has an output and a title`);
      else if (!pack.outputs.includes(p.output as Output) || p.output === 'inbox') errors.push(`${at}: the pack cannot write to '${p.output}'`);
      else if (pack.autonomy[p.output as Output] === 'report' || pack.autonomy[p.output as Output] === undefined) errors.push(`${at}: the pack only reports to '${p.output}'; it cannot propose there`);
    }
  }
  if (o.returned !== undefined && (!Array.isArray(o.returned) || (o.returned as unknown[]).some((x) => !x || typeof x !== 'object' || typeof (x as Record<string, unknown>).note !== 'string' || typeof (x as Record<string, unknown>).reason !== 'string' || !((x as Record<string, unknown>).reason as string).trim()))) errors.push("'returned' is a list of { note, reason }, each with a reason");
  for (const k of ['brief', 'questions', 'read']) if (o[k] !== undefined && (!Array.isArray(o[k]) || (o[k] as unknown[]).some((x) => typeof x !== 'string'))) errors.push(`'${k}' must be a list of lines`);
  if (pack.runner === 'agent') {
    const brief = Array.isArray(o.brief) ? (o.brief as unknown[]) : [];
    if (brief.length > LIMITS.brief) errors.push(`the brief has ${brief.length} lines; keep it to ${LIMITS.brief} and send the rest as notes to the roles that need them`);
    for (const [n, l] of brief.entries()) if (typeof l === 'string' && l.length > LIMITS.line) errors.push(`a brief line is longer than ${LIMITS.line} characters: line ${n + 1} is ${l.length}`);
    if (Array.isArray(o.questions) && o.questions.length > LIMITS.questions) errors.push(`${o.questions.length} questions; ask at most ${LIMITS.questions}`);
    // A reason a note is sent back is a line too: held to the brief line limit and named by the note it returns.
    for (const r of Array.isArray(o.returned) ? (o.returned as unknown[]) : []) {
      const x = r as Record<string, unknown> | null;
      if (x && typeof x.reason === 'string' && x.reason.length > LIMITS.line) errors.push(`the reason ${String(x.note)} is returned with is ${x.reason.length} characters; keep it to ${LIMITS.line}`);
    }
  }
  return errors;
}

/** How long sending an approved proposal may take before it counts as interrupted. */
const SENDING_MS = 10 * 60_000;

export class RoleStore {
  readonly dir: string;
  constructor(root: string, home?: string) { this.dir = join(workspacePaths(root, home).dir, 'roles'); }
  private get file(): string { return join(this.dir, 'state.json'); }
  load(): State {
    const s = readRecord<State>(this.file, { findings: [], items: [], next: { F: 1, I: 1 } });
    // An approval this program stopped in the middle of. It may have been sent or not, so a person looks, rather than nobody seeing it again.
    for (const i of s.items) if (i.status === 'approving' && Date.now() - i.updatedAt > SENDING_MS) Object.assign(i, { status: 'failed', result: 'OneCrew OS stopped while this was being sent. Look whether it is there before you approve it again' });
    // A pause that is over lets go of what it held.
    if (s.pauses?.length) s.pauses = s.pauses.filter((p) => p.until === undefined || p.until > Date.now());
    for (const i of s.items) if (i.status === 'paused' && !heldBy(s, i)) i.status = 'open';
    return s;
  }
  /** Every write passes here, so nothing a pause covers is left open, whichever way it came in. */
  save(s: State): void {
    if (s.pauses?.length) for (const i of s.items) if (i.status === 'open' && heldBy(s, i)) i.status = 'paused';
    writeJsonAtomic(this.file, s);
  }
  pauses(): Pause[] { return this.load().pauses ?? []; }
  /** Runs a read, a change and a save while no other command or the background service can change the Inbox. */
  alone<T>(fn: () => T): T { return withLock(`${this.file}.lock`, fn); }
  log(entry: RunLog): void { mkdirSync(this.dir, { recursive: true }); appendFileSync(join(this.dir, 'runs.jsonl'), `${JSON.stringify(entry)}\n`); }
  runs(): RunLog[] {
    const f = join(this.dir, 'runs.jsonl');
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as RunLog);
  }
  findings(): Finding[] { return this.load().findings; }
  items(): Item[] { return this.load().items; }
  /** The one item that asks for a post's or a message's approval, opened again when the post has a new version. */
  putReview(of: 'post' | 'message', id: string, o: { role: string; title: string; text: string[] }, now: number): Item {
    return this.alone(() => {
      const s = this.load();
      let it = s.items.find((i) => i[of] === id);
      if (it) { delete it.reason; delete it.result; delete it.by; delete it.authority; Object.assign(it, { title: o.title, text: o.text, status: 'open', updatedAt: now }); }
      else { it = { id: `I-${pad(s.next.I++)}`, kind: 'review', role: o.role, title: o.title, severity: 'medium', [of]: id, text: o.text, status: 'open', createdAt: now, updatedAt: now }; s.items.push(it); }
      this.save(s);
      return it;
    });
  }
  settleReview(id: string, o: Pick<Item, 'status' | 'result' | 'reason' | 'by' | 'authority'>, now: number): void {
    this.alone(() => {
      const s = this.load();
      const it = s.items.find((i) => i.id === id);
      if (it) { Object.assign(it, o, { updatedAt: now }); this.save(s); }
    });
  }
}

const pad = (n: number): string => String(n).padStart(4, '0');

/**
 * Whether a finding reaches a person, not only the roles it is addressed to: it has no recipient, it is high or
 * critical, it proposes a write (only a person approves one), the role escalates it, or another role raised the same
 * subject and kind, so two roles agree it matters.
 */
export function significant(r: Pick<RawFinding, 'severity' | 'proposal' | 'escalate'>, recipients: readonly string[], corroborated: boolean): boolean {
  return recipients.length === 0 || rank(r.severity) >= rank('high') || !!r.proposal || r.escalate === true || corroborated;
}

export interface RecordOptions {
  trigger?: string;
  spent?: number;
  now?: number;
  /** The roles that exist, so a note to a role nobody defined fails the run instead of waiting forever. */
  roles?: readonly string[];
  /** Where a note to each role really goes, such as up the chart past a role that is off (`notes.ts`). */
  route?: (names: readonly string[]) => string[];
  /** The roles that watch a kind of finding: each gets the finding as a copy, whoever raised it. */
  watchers?: (kind: string) => readonly string[];
  /** The limits in force (`limitsIn`); the defaults when left out. */
  limits?: Limits;
  /** Whether the role's briefing opens with the matters its reports raised: for a role others report to. */
  rollup?: boolean;
}

/** The most matters a roll-up lists, and the longest title it shows. */
export const ROLLUP = { matters: 5, title: 120 } as const;

/**
 * The matters other roles raised for `role`, as its briefing opens with them. Worked out from the open notes
 * to the role and their findings, never from what a model wrote: one line for each subject and kind however many roles
 * raised it, most severe first, then oldest, at most five, and a count of the rest. Each line names the Inbox item a
 * person answers, which is checked against its role's owners like any other answer.
 */
export function mattersFor(items: readonly Item[], findings: readonly Finding[], role: string, max: number = ROLLUP.matters): string[] {
  const open = (i: Item): boolean => i.status === 'open' || i.status === 'failed';
  const groups = new Map<string, { title: string; severity: Severity; from: string[]; since: number; item: string }>();
  for (const it of items) {
    if (it.to !== role || it.status !== 'open' || !it.findingId || it.role === 'person') continue;
    const f = findings.find((x) => x.id === it.findingId);
    if (!f) continue;
    const key = `${f.subject.trim().toLowerCase()}\n${f.kind.trim().toLowerCase()}`;
    const answer = items.find((i) => i.findingId === f.id && !i.to && open(i))?.id ?? it.id;
    const g = groups.get(key);
    if (!g) { groups.set(key, { title: f.title, severity: f.severity, from: [f.role], since: Math.min(f.firstSeen, it.createdAt), item: answer }); continue; }
    if (!g.from.includes(f.role)) g.from.push(f.role);
    if (rank(f.severity) > rank(g.severity)) Object.assign(g, { severity: f.severity, title: f.title, item: answer });
    g.since = Math.min(g.since, f.firstSeen, it.createdAt);
  }
  const ranked = [...groups.values()].sort((a, b) => rank(b.severity) - rank(a.severity) || a.since - b.since || a.item.localeCompare(b.item));
  if (!ranked.length) return [];
  const cut = (t: string): string => (t.length > ROLLUP.title ? `${t.slice(0, ROLLUP.title - 1)}…` : t);
  const left = ranked.length - Math.min(max, ranked.length);
  return [
    `Matters for you (${ranked.length}):`,
    ...ranked.slice(0, max).map((g) => `- [${g.severity}] ${g.item} ${cut(g.title)} (from ${g.from.join(', ')})`),
    ...(left ? [`${left} more matter${left === 1 ? '' : 's'} for you not listed: onecrew inbox --role ${role} lists them.`] : []),
  ];
}

/**
 * Records one run. A run whose output breaks the schema is stored as a failed run with the reason and changes nothing
 * else. Otherwise each finding is merged by fingerprint. A new or changed finding goes to each role it is addressed to
 * as one note, and to the Inbox, a person's, when it is significant or addressed to nobody.
 */
export function recordRun(store: RoleStore, pack: Pick<Pack, 'name' | 'outputs' | 'autonomy'> & Partial<Pick<Pack, 'runner' | 'reportsTo'>>, output: unknown, o: RecordOptions = {}): { log: RunLog; changed: Finding[] } {
  return store.alone(() => {
    const now = o.now ?? Date.now();
    const base = { at: now, role: pack.name, trigger: o.trigger ?? 'manual', spent: o.spent ?? 0 };
    const errors = check(output, pack, o.roles, o.limits);
    const s = store.load();
    if (!errors.length) {
      const ours = (key: string, id: string): void => {
        const it = s.items.find((i) => i.id === id);
        if (!it || it.to !== pack.name) errors.push(`'${key}': ${id} is not a note to ${pack.name}`);
      };
      for (const id of (output as RunOutput).read ?? []) ours('read', id);
      for (const r of (output as RunOutput).returned ?? []) ours('returned', r.note);
    }
    if (errors.length) {
      const refused = errors.some((e) => e.includes('cannot change its own'));
      const log: RunLog = { ...base, outcome: refused ? 'refused' : 'failed', reason: errors.join('; '), findings: 0 };
      store.log(log);
      return { log, changed: [] };
    }
    const out = output as RunOutput;
    const route = o.route ?? ((n: readonly string[]): string[] => [...n]);
    const changed: Finding[] = [];
    const openItem = (f: Finding, to?: string): Item | undefined => s.items.find((i) => i.findingId === f.id && i.to === to && unanswered(i));
    const upsert = (f: Finding, kind: ItemKind, to?: string): void => {
      const it = openItem(f, to);
      if (it) Object.assign(it, { kind, title: f.title, severity: f.severity, updatedAt: now, status: 'open' });
      else s.items.push({ id: `I-${pad(s.next.I++)}`, kind, role: f.role, title: f.title, severity: f.severity, findingId: f.id, status: 'open', createdAt: now, updatedAt: now, ...(to ? { to } : {}) });
    };
    const put = (f: Finding, change: string, r: RawFinding, addressed: readonly string[]): void => {
      const to = f.to ?? [];
      const corroborated = s.findings.some((x) => x.role !== f.role && x.subject.trim().toLowerCase() === f.subject.trim().toLowerCase() && x.kind.trim().toLowerCase() === f.kind.trim().toLowerCase() && x.status !== 'dismissed' && x.status !== 'done');
      // Once a person has it, it stays with them; a note never takes it back.
      // A watcher's copy does not count as a recipient here: a matter nobody was asked to act on still reaches a person.
      if (f.level !== 'roles' || significant(r, addressed, corroborated)) { f.level = 'person'; upsert(f, f.proposal ? 'review' : 'notify'); }
      else f.level = 'roles';
      for (const t of to) upsert(f, 'notify', t);
      f.history.push({ at: now, change: to.length ? `${change}; to ${to.join(', ')}${f.level === 'person' ? ' and a person' : ''}` : change });
      changed.push(f);
    };
    for (const r of out.findings) {
      const fp = fingerprint(pack.name, r.subject, r.kind);
      const addressed = [...new Set(route([...(r.to ?? pack.reportsTo ?? []), ...(r.cc ?? [])]))].filter((x) => x !== pack.name);
      const to = [...new Set([...addressed, ...route(o.watchers?.(r.kind) ?? [])])].filter((x) => x !== pack.name);
      const fields = { title: r.title.trim(), detail: (r.detail ?? '').trim(), evidence: r.evidence, severity: r.severity, confidence: r.confidence ?? 0.5, ...(r.proposal ? { proposal: r.proposal } : {}), ...(to.length ? { to } : {}), ...(r.re ? { re: r.re } : {}) };
      const old = s.findings.find((f) => f.fingerprint === fp);
      const held = s.pauses?.find((p) => covers(p, { finding: r, role: pack.name, title: r.title, severity: r.severity }));
      if (held) held.held++;
      if (!old) {
        const f: Finding = { id: `F-${pad(s.next.F++)}`, fingerprint: fp, role: pack.name, subject: r.subject, kind: r.kind, ...fields, status: 'new', firstSeen: now, lastSeen: now, seen: 1, history: [], level: 'roles' };
        s.findings.push(f);
        put(f, 'found', r, addressed);
        continue;
      }
      old.lastSeen = now;
      old.seen++;
      const rose = rank(r.severity) > rank(old.severity);
      if (old.status === 'dismissed' && !rose) continue;
      if (old.status === 'done' && old.output) {
        // Already filed: the next approval comments on that issue instead of filing again.
        Object.assign(old, fields, { status: 'updated' });
        put(old, rose ? `seen again, more severe (${r.severity})` : 'seen again after it was handled', r, addressed);
        continue;
      }
      const what = rose ? `more severe: ${old.severity} to ${r.severity}` : old.status === 'dismissed' ? '' : old.status === 'done' ? 'came back after it was gone' : r.title.trim() !== old.title || (r.detail ?? '').trim() !== old.detail ? 'details changed' : r.proposal && r.proposal.repo !== old.proposal?.repo ? 'can be approved now' : '';
      Object.assign(old, fields);
      if (old.status === 'dismissed') old.status = 'updated';
      if (what) { if (old.status !== 'accepted') old.status = 'updated'; put(old, what, r, addressed); }
    }
    const role = pack.name;
    const note = (title: string, text: string[], kind: ItemKind, to?: string): void => {
      const it = s.items.find((i) => i.role === role && i.kind === kind && !i.findingId && i.title === title && i.to === to && (i.status === 'open' || i.status === 'paused'));
      if (it) Object.assign(it, { text, updatedAt: now });
      else s.items.push({ id: `I-${pad(s.next.I++)}`, kind, role, title, severity: 'info', text, status: 'open', createdAt: now, updatedAt: now, ...(to ? { to } : {}) });
    };
    // A role that reports to others briefs them, not a person; a role at the top of the chart briefs a person.
    const briefTo = route(pack.reportsTo ?? []).filter((x) => x !== role);
    const brief = [...(o.rollup ? mattersFor(s.items, s.findings, role, o.limits?.decisions ?? ROLLUP.matters) : []), ...(out.brief ?? [])];
    if (brief.length) { if (briefTo.length) for (const t of briefTo) note(`${roleName(role)} briefing`, brief, 'notify', t); else note(`${roleName(role)} briefing`, brief, 'notify'); }
    for (const q of out.questions ?? []) note(q, [q], 'question');
    for (const id of out.read ?? []) { const it = s.items.find((i) => i.id === id)!; if (it.status === 'open') Object.assign(it, { status: 'read', updatedAt: now }); }
    // Accept or return: a role above sends a note back down with its reason, and the sender reads it next run.
    for (const r of out.returned ?? []) {
      const it = s.items.find((i) => i.id === r.note)!;
      Object.assign(it, { status: 'read', reason: `returned: ${r.reason.trim()}`, updatedAt: now });
      s.items.push({ id: `I-${pad(s.next.I++)}`, kind: 'notify', role, to: it.role, title: `Returned by ${role}: ${it.title}`, severity: it.severity, text: [r.reason.trim()], ...(it.findingId ? { findingId: it.findingId } : {}), status: 'open', createdAt: now, updatedAt: now });
      const f = s.findings.find((x) => x.id === it.findingId);
      if (f) f.history.push({ at: now, change: `returned by ${role}: ${r.reason.trim()}` });
    }
    store.save(s);
    const log: RunLog = { ...base, outcome: 'ok', findings: out.findings.length };
    store.log(log);
    return { log, changed };
  });
}

/** Puts a note from the engine itself in the Inbox, such as a role held back by its budget; the same open note is updated, not repeated. */
export function addNote(store: RoleStore, role: string, title: string, text: string[], now = Date.now()): Item {
  return store.alone(() => {
    const s = store.load();
    let it = s.items.find((i) => i.role === role && i.kind === 'notify' && !i.findingId && !i.to && i.title === title && (i.status === 'open' || i.status === 'paused'));
    const held = s.pauses?.find((p) => covers(p, { role, title, severity: 'medium' }));
    if (held) held.held++;
    if (it) Object.assign(it, { text, updatedAt: now });
    else { it = { id: `I-${pad(s.next.I++)}`, kind: 'notify', role, title, severity: 'medium', text, status: 'open', createdAt: now, updatedAt: now }; s.items.push(it); }
    store.save(s);
    return it;
  });
}

/**
 * Open Inbox items, most severe first and, within that, newest first. Without `role` it is a person's Inbox; with it,
 * the notes other roles sent that role, which a person can read too.
 */
export function inbox(store: RoleStore, all = false, role?: string): Item[] {
  return store.items().filter((i) => i.to === role && (all || i.status === 'open' || i.status === 'failed')).sort((a, b) => rank(b.severity) - rank(a.severity) || b.updatedAt - a.updatedAt);
}

/** Pauses an item and, by its scope, everything like it; what is open now and covered leaves the Inbox at once. */
export function pause(store: RoleStore, id: string, o: { scope?: PauseScope; ms?: number | undefined; now?: number; who?: Answerer | undefined } = {}): { pause: Pause; held: number } {
  return store.alone(() => {
    const now = o.now ?? Date.now(), s = store.load(), it = s.items.find((i) => i.id === id);
    if (!it) throw new Error(`no Inbox item ${id}`);
    if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${id} is already ${it.status}`);
    if (!pausable(it) || it.to) throw new Error(`${id} waits for an answer, so it cannot be paused`);
    const what = pauseFor(o.scope ?? 'same', it, s.findings.find((f) => f.id === it.findingId));
    if (!what) throw new Error(`${id} cannot be paused that widely: it does not say which repository it is about, or that is the same as pausing only this`);
    // Pausing the same thing again only changes for how long.
    s.pauses = (s.pauses ?? []).filter((p) => pauseWords(p) !== pauseWords(what));
    s.next.P ??= 1;
    const p: Pause = { id: `P-${s.next.P++}`, ...what, severity: it.severity, at: now, held: 0, ...(o.who ? { by: o.who.by } : {}), ...(o.ms !== undefined ? { until: now + o.ms } : {}) };
    s.pauses.push(p);
    if (it.status === 'failed') it.status = 'open';
    const covered = s.items.filter((i) => i.status === 'open' && !i.to && heldBy(s, i)).length;
    store.save(s);
    return { pause: p, held: covered };
  });
}

/** Ends a pause. What it held is in the Inbox again. */
export function resume(store: RoleStore, id: string): { pause: Pause; back: number } {
  return store.alone(() => {
    const s = store.load(), p = s.pauses?.find((x) => x.id === id);
    if (!p) throw new Error(`no pause ${id}`);
    const before = s.items.filter((i) => i.status === 'paused' && !i.to);
    s.pauses = s.pauses!.filter((x) => x !== p);
    for (const i of s.items) if (i.status === 'paused' && !heldBy(s, i)) i.status = 'open';
    store.save(s);
    return { pause: p, back: before.filter((i) => i.status === 'open').length };
  });
}

/** Hands an approved item to where it goes. Returns what was made there; throws with the reason when it cannot. */
export type Deliver = (finding: Finding, item: Item) => Promise<{ ref: string; url?: string; note: string }>;

/**
 * Making something of an item: what its assistant proposed, or with `as` what the person chose. The item is marked
 * before the output is called, so a second approval of the same item (or a crash half way) never writes twice; a failed
 * delivery can be approved again.
 */
export async function approve(store: RoleStore, id: string, deliver: Deliver, now = Date.now(), who?: Answerer, as?: { output: Output; of: (it: Item, f?: Finding) => Finding }): Promise<Item> {
  const { item, f, output } = store.alone(() => {
    const s = store.load();
    const it = s.items.find((i) => i.id === id);
    if (!it) throw new Error(`no Inbox item ${id}`);
    if (it.kind !== 'review' && !as) throw new Error(`${id} is a ${it.kind} item and proposes nothing: say what to make of it, or mark it as done (inbox done ${id})`);
    if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${id} is already ${it.status}: it is not sent again`);
    const had = s.findings.find((x) => x.id === it.findingId), found = as ? as.of(it, had) : had, to = as?.output ?? had?.proposal?.output;
    if (!found || !to) throw new Error(`${id} has no proposal to send`);
    Object.assign(it, { status: 'approving', updatedAt: now, ...answeredBy(who) });
    store.save(s);
    return { item: it, f: found, output: to };
  });
  try {
    const r = await deliver(f, item);
    return store.alone(() => {
      const after = store.load();
      const i2 = after.items.find((x) => x.id === id)!;
      const f2 = after.findings.find((x) => x.id === f.id);
      Object.assign(i2, { status: 'done', result: r.note, ...(r.url ? { url: r.url } : {}), updatedAt: now });
      if (f2) {
        Object.assign(f2, { status: 'done', output: { kind: output, ref: r.ref, ...(r.url ? { url: r.url } : {}) } });
        f2.history.push({ at: now, change: `approved: ${r.note}` });
      }
      store.save(after);
      return i2;
    });
  } catch (e) {
    store.alone(() => {
      const after = store.load();
      Object.assign(after.items.find((x) => x.id === id)!, { status: 'failed', result: (e as Error).message, updatedAt: now });
      store.save(after);
    });
    throw e;
  }
}

/** Rejecting an item: the reason is kept and the finding is dismissed, so the same fingerprint does not come back as new. */
export function reject(store: RoleStore, id: string, reason: string, now = Date.now(), who?: Answerer): Item {
  return store.alone(() => {
    const s = store.load();
    const it = s.items.find((i) => i.id === id);
    if (!it) throw new Error(`no Inbox item ${id}`);
    if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${id} is already ${it.status}`);
    Object.assign(it, { status: 'rejected', ...(reason.trim() ? { reason: reason.trim() } : {}), updatedAt: now, ...answeredBy(who) });
    const f = s.findings.find((x) => x.id === it.findingId);
    if (f) {
      f.status = 'dismissed';
      f.history.push({ at: now, change: reason.trim() ? `dismissed: ${reason.trim()}` : 'dismissed' });
      // Dropped by a person: the roles it went to stop working on it too.
      for (const n of s.items) if (n.findingId === f.id && n.id !== it.id && n.to && n.status === 'open') Object.assign(n, { status: 'read', updatedAt: now });
    }
    store.save(s);
    return it;
  });
}

/** The longest reason a person may send a note back with. */
export const SEND_BACK_REASON = 200;

/**
 * Sending a person's Inbox item back to the assistant that wrote it, with what is wrong or missing. The item leaves the person's Inbox; the assistant gets a note with the reason, quoted as untrusted text in its
 * next prompt, and its finding comes back to the person when the assistant finds it again. Nothing else is told.
 */
export function sendBack(store: RoleStore, id: string, reason: string, now = Date.now(), who?: Answerer): Item {
  return store.alone(() => {
    const why = reason.trim();
    if (!why) throw new Error('say what is wrong or missing: the reason is what the assistant fixes');
    if (why.length > SEND_BACK_REASON) throw new Error(`refused: 'reason' is ${why.length} characters; keep it to ${SEND_BACK_REASON}`);
    const s = store.load();
    const it = s.items.find((i) => i.id === id);
    if (!it) throw new Error(`no Inbox item ${id}`);
    if (it.to) throw new Error(`${id} is a note to ${it.to}, not a matter for a person: only a person's Inbox item is sent back`);
    if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${id} is already ${it.status}`);
    const by = who?.by ?? 'a person';
    Object.assign(it, { status: 'read', reason: `sent back: ${why}`, updatedAt: now, ...answeredBy(who) });
    s.items.push({ id: `I-${pad(s.next.I++)}`, kind: 'notify', role: 'person', to: it.role, title: `Sent back by ${by}: ${it.title}`, severity: it.severity, text: [why], ...(it.findingId ? { findingId: it.findingId } : {}), status: 'open', createdAt: now, updatedAt: now, ...answeredBy(who) });
    const f = s.findings.find((x) => x.id === it.findingId);
    if (f) f.history.push({ at: now, change: `sent back by ${by}: ${why}` });
    store.save(s);
    return it;
  });
}

/** Acknowledging an item: the person has seen it and nothing is written. It leaves the open ones and stays in the record. */
export function markRead(store: RoleStore, id: string, now = Date.now(), who?: Answerer): Item {
  return store.alone(() => {
    const s = store.load();
    const it = s.items.find((i) => i.id === id);
    if (!it) throw new Error(`no Inbox item ${id}`);
    if (it.status !== 'open' && it.status !== 'failed') throw new Error(`${id} is already ${it.status}`);
    Object.assign(it, { status: 'read', updatedAt: now, ...answeredBy(who) });
    const f = s.findings.find((x) => x.id === it.findingId);
    if (f && f.status !== 'done') f.status = 'accepted';
    store.save(s);
    return it;
  });
}

/** What a runner sends back: its findings, Inbox items and run log, for `onecrew role import` on the person's computer. */
export interface Exported { kind: 'onecrew-roles'; runner: string; findings: Finding[]; items: Item[]; runs: RunLog[] }

export function exportState(store: RoleStore, runner: string): Exported {
  const s = store.load();
  return { kind: 'onecrew-roles', runner, findings: s.findings, items: s.items, runs: store.runs() };
}

/**
 * Brings a runner's results into this computer's Inbox. A finding is matched by its fingerprint, so importing the same
 * export twice, or a later one, never adds a second copy: a newer remote sighting updates the local finding, and its
 * open item is added only when nothing open stands for it here. A finding dismissed here stays dismissed unless it got
 * worse. Runs already in the log are skipped.
 */
export function mergeRemote(store: RoleStore, data: unknown, now = Date.now()): { findings: number; items: number; runs: number } {
  return store.alone(() => {
    const d = data as Partial<Exported>;
    if (!d || d.kind !== 'onecrew-roles' || !Array.isArray(d.findings) || !Array.isArray(d.items) || !Array.isArray(d.runs)) throw new Error('this is not an export of onecrew roles (onecrew role export)');
    const s = store.load();
    const counted = { findings: 0, items: 0, runs: 0 };
    const via = `from the runner ${String(d.runner ?? 'unknown')}`;
    for (const r of d.findings) {
      const remoteOpen = d.items.filter((i) => i.findingId === r.id && (i.status === 'open' || i.status === 'failed'));
      let local = s.findings.find((f) => f.fingerprint === r.fingerprint);
      if (!local) {
        local = { ...r, id: `F-${pad(s.next.F++)}`, history: [...r.history, { at: now, change: `imported ${via}` }] };
        delete local.output;
        s.findings.push(local);
        counted.findings++;
      } else if (r.lastSeen > local.lastSeen) {
        const rose = rank(r.severity) > rank(local.severity);
        if (local.status === 'dismissed' && !rose) { local.lastSeen = r.lastSeen; continue; }
        Object.assign(local, { title: r.title, detail: r.detail, evidence: r.evidence, severity: r.severity, confidence: r.confidence, lastSeen: r.lastSeen, seen: Math.max(local.seen, r.seen), ...(r.proposal ? { proposal: r.proposal } : {}) });
        if (local.status === 'dismissed' || local.status === 'done') local.status = 'updated';
        local.history.push({ at: now, change: `seen again ${via}` });
        counted.findings++;
      } else continue;
      if (r.to) local.to = r.to;
      if (r.level === 'person' || local.level === undefined) local.level = r.level ?? 'person';
      // One open item per reader: a person's, and one per role the note went to.
      for (const it of remoteOpen) {
        if (s.items.some((i) => i.findingId === local!.id && i.to === it.to && unanswered(i))) continue;
        s.items.push({ id: `I-${pad(s.next.I++)}`, kind: it.kind, role: it.role, title: it.title, severity: it.severity, findingId: local.id, status: 'open', createdAt: now, updatedAt: now, ...(it.to ? { to: it.to } : {}) });
        counted.items++;
      }
    }
    // Briefings and questions: one per role, title and time.
    for (const it of d.items.filter((i) => !i.findingId && i.status === 'open')) {
      if (s.items.some((x) => !x.findingId && x.role === it.role && x.title === it.title && x.createdAt === it.createdAt)) continue;
      s.items.push({ ...it, id: `I-${pad(s.next.I++)}` });
      counted.items++;
    }
    store.save(s);
    const seen = new Set(store.runs().map((r) => `${r.at}|${r.role}|${r.trigger}`));
    for (const r of d.runs) if (!seen.has(`${r.at}|${r.role}|${r.trigger}`)) { store.log(r); counted.runs++; }
    return counted;
  });
}
