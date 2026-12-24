/**
 * One delivery router (#257, plan: .docs/channels-plan.md). A target is named once in `.onecrew/delivery.json` and reused
 * by every job and role; rules decide which messages go to which target by scope, severity, kind and source, with quiet
 * hours and a digest. The Inbox stays the record: a message carries a title, its source and a pointer to the Inbox item,
 * never evidence, detail or source code, and a queued message whose Inbox item was answered or read is dropped, so every
 * surface agrees. Sending is a seam per target kind; a failed send is retried with backoff, a message is never sent twice
 * to the same target, and every outcome is written to the delivery log.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { SEVERITIES, rank, type Severity } from '../roles/store.ts';

/** Kinds that can be sent today, and the ones planned (#258, #259), which a rule may name but which do not send yet. */
export const BUILT = ['desktop', 'file', 'github-issue', 'push', 'slack', 'email', 'teams', 'discord', 'telegram', 'whatsapp'] as const;
/** Kinds named but not built. None today; a delivery file that names an unknown kind still fails at once. */
export const PLANNED = [] as const;
export type TargetKind = (typeof BUILT)[number] | (typeof PLANNED)[number];
/**
 * `escalated` is a role note that moved up the chart for want of an answer and `decided` is a person's answer to an
 * Inbox item (issue 279): each carries ids, a title, who and the answer, never a note's detail or evidence.
 */
export const MESSAGE_KINDS = ['finding', 'question', 'briefing', 'job-failed', 'job-finished', 'escalated', 'decided'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface Target {
  name: string;
  kind: TargetKind;
  /** For `file`: where lines are appended, relative to the workspace. */
  path?: string;
  /** The environment variable that holds the target's secret, for kinds that need one. Never the secret itself. */
  secretEnv?: string;
  /** For `github-issue`: the repository, as owner/name, where each message becomes one issue (issue 260). */
  repo?: string;
  /** For `push`: the company hub's host name, such as hub.example.com. Each message goes to your phones paired with it (issue 262). */
  hub?: string;
  /** For `email`: who it goes to (addresses separated by commas), who it is from, and the server as host or host:port (issue 258). */
  to?: string;
  from?: string;
  smtp?: string;
  /** For `email`: the account to sign in as, when it is not the from address. */
  user?: string;
  /** For `telegram`: the chat the bot writes to, a numeric id or @channel (issue 259). */
  chat?: string;
  /** For `whatsapp`: the business phone number's id in Meta, and the approved template and its language; `to` is one number. */
  phoneId?: string;
  template?: string;
  lang?: string;
}
export interface Rule {
  target: string;
  /** `company` or a scope (`department:x`, `product:x`, `project:x`); matches that scope and everything under it. */
  scope?: string;
  minSeverity?: Severity;
  kinds?: MessageKind[];
  /** A role or job id. */
  source?: string;
  /** `HH:MM-HH:MM` in the computer's local time: messages are held until it ends. */
  quiet?: string;
  digest?: 'none' | 'hourly' | 'daily';
}
export interface Config { version: 1; targets: Target[]; rules: Rule[] }
export interface Message {
  /** Stable for the same thing: a repeat of the same key and version is not sent again. */
  key: string;
  version?: string;
  source: string;
  kind: MessageKind;
  severity: Severity;
  title: string;
  /** The scope chain of where it happened, narrowest first, ending at `company`. */
  scopes: string[];
  /** The Inbox item it points to, when there is one. */
  item?: string;
  link?: string;
}
export interface Entry { at: number; key: string; target: string; outcome: 'sent' | 'held' | 'retry' | 'failed' | 'dropped' | 'skipped' | 'closed'; attempt?: number; reason?: string }
interface Queued { msg: Message; target: string; due: number; attempt: number; why: 'quiet' | 'digest' | 'retry' }
/** A message that lives on a target as something that can be answered and closed, like a GitHub issue: where it is. */
export interface Opened { target: string; key: string; ref: string; item?: string; seenComment?: number }
interface State { sent: Record<string, number>; queue: Queued[]; opened?: Opened[] }

export interface Seams {
  /**
   * Sends the text. For a target that keeps one thread per message (github-issue), `m` is the message and `known` where
   * an earlier version of it went; the return is where it is now, so the next version updates it instead of repeating it.
   */
  send: (target: Target, text: string, root: string, m?: Message, known?: string) => string | void;
  /** Closes what a message opened on a target once its Inbox item is answered or read anywhere. */
  close?: (target: Target, ref: string, why: string) => void;
  /** Whether an Inbox item still waits on someone; a held message for a closed item is dropped. */
  isOpen: (item: string) => boolean;
}

const cfgFile = (root: string): string => join(root, '.onecrew', 'delivery.json');
export const config = (root: string): Config => readJson<Config>(cfgFile(root), { version: 1, targets: [], rules: [] });
export const saveConfig = (root: string, c: Config): void => { const p = checkConfig(c); if (p.length) throw new Error(`refused: ${p.join('; ')}`); writeJsonAtomic(cfgFile(root), c); };
const stateFile = (dir: string): string => join(dir, 'state.json');
const logFile = (dir: string): string => join(dir, 'log.jsonl');
const load = (dir: string): State => readJson<State>(stateFile(dir), { sent: {}, queue: [] });
const save = (dir: string, s: State): void => writeJsonAtomic(stateFile(dir), s);
const note = (dir: string, e: Entry): void => { mkdirSync(dir, { recursive: true }); appendFileSync(logFile(dir), `${JSON.stringify(e)}\n`); };
export function readLog(dir: string): Entry[] {
  if (!existsSync(logFile(dir))) return [];
  return readFileSync(logFile(dir), 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Entry]; } catch { return []; } });
}

const SECRET_OF: Record<string, string> = { slack: 'the webhook address', email: 'the password', teams: 'the workflow address', discord: 'the webhook address', telegram: 'the bot token', whatsapp: 'the access token' };
const EMAIL = /^[^\s@<>,;:"]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const SECRETISH = /(token|secret|password|apikey|api_key|webhook|https?:\/\/)/i;
export function checkConfig(c: Config): string[] {
  const out: string[] = [];
  const names = new Set<string>();
  for (const t of c.targets) {
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(t.name)) out.push(`target name '${t.name}' must be lower-case letters, digits, '.', '_' or '-'`);
    if (names.has(t.name)) out.push(`target ${t.name} is defined twice`);
    names.add(t.name);
    if (!([...BUILT, ...PLANNED] as string[]).includes(t.kind)) out.push(`target ${t.name}: '${t.kind}' is not a target kind`);
    if (t.kind === 'file' && !t.path) out.push(`target ${t.name}: a file target needs a path`);
    if (t.kind === 'github-issue' && !/^[\w.-]+\/[\w.-]+$/.test(t.repo ?? '')) out.push(`target ${t.name}: a github-issue target needs --repo owner/name`);
    if (t.kind === 'push' && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i.test(t.hub ?? '')) out.push(`target ${t.name}: a push target needs --hub, the hub's host name`);
    if (t.kind in SECRET_OF && !t.secretEnv) out.push(`target ${t.name}: a ${t.kind} target needs --secret-env, the variable that holds ${SECRET_OF[t.kind]}`);
    if (t.kind === 'telegram' && !/^(-?\d{1,20}|@[A-Za-z]\w{4,31})$/.test(t.chat ?? '')) out.push(`target ${t.name}: a telegram target needs --chat, the chat's numeric id or @channel`);
    if (t.kind === 'whatsapp') {
      if (!/^\+?\d{8,15}$/.test(t.to ?? '')) out.push(`target ${t.name}: a whatsapp target needs --to, one phone number with its country code, such as +9779800000000`);
      if (!/^\d{5,20}$/.test(t.phoneId ?? '')) out.push(`target ${t.name}: a whatsapp target needs --phone-id, the business number's id in Meta`);
      if (!/^[a-z0-9_]{1,512}$/.test(t.template ?? '')) out.push(`target ${t.name}: a whatsapp target needs --template, the name of a template Meta approved`);
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(t.lang ?? '')) out.push(`target ${t.name}: a whatsapp target needs --lang, the template's language code, such as en_US`);
    }
    if (t.kind === 'email') {
      if (!(t.to ?? '').split(',').every((a) => EMAIL.test(a.trim()))) out.push(`target ${t.name}: an email target needs --to, one or more addresses separated by commas`);
      if (!EMAIL.test(t.from ?? '')) out.push(`target ${t.name}: an email target needs --from, the address it is sent from`);
      if (t.user !== undefined && !/^[^\s:]{1,200}$/.test(t.user)) out.push(`target ${t.name}: --user is the account name, with no spaces`);
      const [h, p] = (t.smtp ?? '').split(':');
      if (!HOST.test(h ?? '') || (p !== undefined && !(Number.isInteger(Number(p)) && Number(p) > 0 && Number(p) < 65536))) out.push(`target ${t.name}: an email target needs --smtp, the mail server as host or host:port`);
    }
    if (t.path && (t.path.startsWith('/') || t.path.includes('..'))) out.push(`target ${t.name}: the path stays inside the workspace`);
    if (t.secretEnv && !/^[A-Z][A-Z0-9_]{0,63}$/.test(t.secretEnv)) out.push(`target ${t.name}: secretEnv names an environment variable, not a value`);
    for (const [k, v] of Object.entries(t)) if (!['secretEnv', 'name', 'to', 'from'].includes(k) && typeof v === 'string' && SECRETISH.test(v) && k !== 'kind') out.push(`target ${t.name}: ${k} looks like a secret or an address; secrets come from the environment`);
  }
  for (const [i, r] of c.rules.entries()) {
    if (!names.has(r.target)) out.push(`rule ${i + 1}: no target '${r.target}'`);
    if (r.scope && !/^(company|(department|product|project):[a-z0-9._-]+)$/.test(r.scope)) out.push(`rule ${i + 1}: '${r.scope}' is not a scope`);
    if (r.minSeverity && !SEVERITIES.includes(r.minSeverity)) out.push(`rule ${i + 1}: '${r.minSeverity}' is not a severity`);
    for (const k of r.kinds ?? []) if (!MESSAGE_KINDS.includes(k)) out.push(`rule ${i + 1}: '${k}' is not a message kind (${MESSAGE_KINDS.join(', ')})`);
    if (r.quiet && !parseQuiet(r.quiet)) out.push(`rule ${i + 1}: quiet hours are HH:MM-HH:MM`);
    if (r.digest && !['none', 'hourly', 'daily'].includes(r.digest)) out.push(`rule ${i + 1}: digest is none, hourly or daily`);
  }
  return out;
}

const parseQuiet = (q: string): [number, number] | undefined => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(q);
  return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : undefined;
};

/** When quiet hours that cover `now` end, or undefined when `now` is outside them. Local time. */
export function quietUntil(q: string, now: number): number | undefined {
  const r = parseQuiet(q);
  if (!r) return undefined;
  const [from, to] = r;
  const d = new Date(now);
  const min = d.getHours() * 60 + d.getMinutes();
  const inside = from <= to ? min >= from && min < to : min >= from || min < to;
  if (!inside) return undefined;
  const end = new Date(d);
  end.setHours(Math.floor(to / 60), to % 60, 0, 0);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}

const nextDigest = (d: 'hourly' | 'daily', now: number): number => {
  const t = new Date(now);
  if (d === 'hourly') { t.setMinutes(0, 0, 0); t.setHours(t.getHours() + 1); } else { t.setHours(8, 0, 0, 0); if (t.getTime() <= now) t.setDate(t.getDate() + 1); }
  return t.getTime();
};

/** The targets a message goes to, one entry per target, from the first rule that sends there. */
export function route(c: Config, m: Message): Rule[] {
  const seen = new Set<string>();
  return c.rules.filter((r) => {
    if (seen.has(r.target)) return false;
    if (r.scope && r.scope !== 'company' && !m.scopes.includes(r.scope)) return false;
    if (r.minSeverity && rank(m.severity) < rank(r.minSeverity)) return false;
    if (r.kinds?.length && !r.kinds.includes(m.kind)) return false;
    if (r.source && r.source !== m.source) return false;
    seen.add(r.target);
    return true;
  });
}

/** The text a target receives: a title, its source and where to read it. Nothing else of the finding. */
export const render = (m: Message): string => `[${m.severity}] ${m.title} (from ${m.source}${m.item ? `, Inbox ${m.item}` : ''})${m.link ? ` ${m.link}` : ''}`;
const renderDigest = (ms: Message[]): string => [`${ms.length} message${ms.length === 1 ? '' : 's'} from OneCrew OS:`, ...ms.map((m) => `- ${render(m)}`)].join('\n');
const sentKey = (m: Message, target: string): string => `${m.key}#${m.version ?? ''}@${target}`;
const BACKOFF = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];

/** Each message is its own thread on a github-issue target: one issue per message, never one issue for a digest. */
const threaded = (t: Target): boolean => t.kind === 'github-issue';

function attempt(root: string, dir: string, s: State, target: Target, msgs: Message[], attemptNo: number, seams: Seams, now: number): void {
  for (const batch of threaded(target) ? msgs.map((m) => [m]) : [msgs]) attemptOne(root, dir, s, target, batch, attemptNo, seams, now);
}

function attemptOne(root: string, dir: string, s: State, target: Target, msgs: Message[], attemptNo: number, seams: Seams, now: number): void {
  const text = msgs.length === 1 ? render(msgs[0]!) : renderDigest(msgs);
  try {
    if (!(BUILT as readonly string[]).includes(target.kind)) throw new Error(`${target.kind} targets are not built yet`);
    if (threaded(target)) {
      const m = msgs[0]!;
      const was = (s.opened ?? []).find((o) => o.target === target.name && o.key === m.key);
      const ref = seams.send(target, text, root, m, was?.ref);
      if (ref && !was && m.item) s.opened = [...(s.opened ?? []), { target: target.name, key: m.key, ref, ...(m.item ? { item: m.item } : {}) }];
    } else seams.send(target, text, root, msgs.length === 1 ? msgs[0] : undefined);
    for (const m of msgs) { s.sent[sentKey(m, target.name)] = now; note(dir, { at: now, key: m.key, target: target.name, outcome: 'sent', attempt: attemptNo }); }
  } catch (e) {
    const reason = (e as Error).message.slice(0, 200);
    const permanent = !(BUILT as readonly string[]).includes(target.kind);
    for (const m of msgs) {
      if (permanent || attemptNo > BACKOFF.length) { note(dir, { at: now, key: m.key, target: target.name, outcome: 'failed', attempt: attemptNo, reason }); continue; }
      s.queue.push({ msg: m, target: target.name, due: now + BACKOFF[attemptNo - 1]!, attempt: attemptNo + 1, why: 'retry' });
      note(dir, { at: now, key: m.key, target: target.name, outcome: 'retry', attempt: attemptNo, reason });
    }
  }
}

/** Routes one message: sends now, or holds it for quiet hours or a digest. Returns the targets it went to or was held for. */
export function deliver(root: string, dir: string, m: Message, seams: Seams, now = Date.now(), c: Config = config(root)): string[] {
  const s = load(dir);
  const out: string[] = [];
  for (const r of route(c, m)) {
    const target = c.targets.find((t) => t.name === r.target)!;
    if (s.sent[sentKey(m, target.name)] || s.queue.some((q) => q.target === target.name && sentKey(q.msg, q.target) === sentKey(m, target.name))) { note(dir, { at: now, key: m.key, target: target.name, outcome: 'skipped', reason: 'already sent or waiting' }); continue; }
    out.push(target.name);
    const quiet = r.quiet ? quietUntil(r.quiet, now) : undefined;
    const digest = r.digest && r.digest !== 'none' ? nextDigest(r.digest, now) : undefined;
    if (quiet !== undefined || digest !== undefined) {
      const due = Math.max(quiet ?? 0, digest ?? 0);
      s.queue.push({ msg: m, target: target.name, due, attempt: 1, why: digest !== undefined ? 'digest' : 'quiet' });
      note(dir, { at: now, key: m.key, target: target.name, outcome: 'held', reason: digest !== undefined ? `${r.digest} digest` : 'quiet hours' });
      continue;
    }
    attempt(root, dir, s, target, [m], 1, seams, now);
  }
  save(dir, s);
  return out;
}

/** Sends what is due: held and retried messages, a digest as one message per target. Drops messages whose Inbox item closed. */
export function flush(root: string, dir: string, seams: Seams, now = Date.now(), c: Config = config(root)): { sent: number; dropped: number; waiting: number; closed: number } {
  const s = load(dir);
  const due = s.queue.filter((q) => q.due <= now);
  s.queue = s.queue.filter((q) => q.due > now);
  let dropped = 0; let sent = 0;
  const live: Queued[] = [];
  for (const q of due) {
    if (q.msg.item && !seams.isOpen(q.msg.item)) { dropped++; note(dir, { at: now, key: q.msg.key, target: q.target, outcome: 'dropped', reason: `Inbox ${q.msg.item} was answered or read` }); continue; }
    if (!c.targets.some((t) => t.name === q.target)) { dropped++; note(dir, { at: now, key: q.msg.key, target: q.target, outcome: 'dropped', reason: 'the target was removed' }); continue; }
    live.push(q);
  }
  const groups = new Map<string, Queued[]>();
  for (const q of live) { const k = `${q.target}|${q.attempt}`; groups.set(k, [...(groups.get(k) ?? []), q]); }
  for (const qs of groups.values()) {
    const target = c.targets.find((t) => t.name === qs[0]!.target)!;
    const before = Object.keys(s.sent).length;
    attempt(root, dir, s, target, qs.map((q) => q.msg), qs[0]!.attempt, seams, now);
    sent += Object.keys(s.sent).length - before;
  }
  const closed = closeAnswered(dir, s, seams, now, c);
  save(dir, s);
  return { sent, dropped, waiting: s.queue.length, closed };
}

/**
 * An answer on one surface closes the message on all (issue 260): what a message opened on a target, such as a GitHub
 * issue, is closed once its Inbox item was answered or read, wherever that happened. A close that fails is tried again
 * on the next flush.
 */
function closeAnswered(dir: string, s: State, seams: Seams, now: number, c: Config): number {
  let closed = 0;
  const keep: Opened[] = [];
  for (const o of s.opened ?? []) {
    const target = c.targets.find((t) => t.name === o.target);
    if (!target) continue;
    if (!o.item || seams.isOpen(o.item) || !seams.close) { keep.push(o); continue; }
    try {
      seams.close(target, o.ref, `Inbox ${o.item} was answered or read in OneCrew OS.`);
      closed++;
      note(dir, { at: now, key: o.key, target: o.target, outcome: 'closed', reason: `Inbox ${o.item} was answered or read` });
    } catch (e) {
      keep.push(o);
      note(dir, { at: now, key: o.key, target: o.target, outcome: 'retry', reason: `could not close ${o.ref}: ${(e as Error).message.slice(0, 160)}` });
    }
  }
  s.opened = keep;
  return closed;
}

/** What messages opened on targets and still wait on an answer, with the last comment read on each. */
export const opened = (dir: string): Opened[] => load(dir).opened ?? [];
export function markRead(dir: string, target: string, key: string, seenComment: number): void {
  const s = load(dir);
  const o = (s.opened ?? []).find((x) => x.target === target && x.key === key);
  if (o) { o.seenComment = Math.max(o.seenComment ?? 0, seenComment); save(dir, s); }
}

export const waiting = (dir: string): { target: string; key: string; due: number; why: string }[] => load(dir).queue.map((q) => ({ target: q.target, key: q.msg.key, due: q.due, why: q.why }));
