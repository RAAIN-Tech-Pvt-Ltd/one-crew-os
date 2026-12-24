/**
 * Personal rules (issue 221): instructions a person keeps outside every repository, such as "do not push today" or
 * "use the work account for this client". Each rule names who receives it by agent (provider), account, repository and
 * session; a dimension left empty matches everything, values within a dimension are alternatives, and every dimension
 * set must match. A named rule set groups rules, has targets of its own and is switched on or off as one.
 *
 * The rules are stored in one file under the OneCrew data folder, readable only by its owner, and are never written
 * into a repository. They are told to a session started in OneCrew as a block of their own, apart from the shared
 * context, which stays information. The repository's own rules and checks always come first; a personal rule never
 * loosens a protection or an approval, and when two personal rules conflict the more specific one wins.
 */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { findSecrets } from '../standards/secrets.ts';
import { gitBranchCheck, type BranchCheck, type BranchEnd } from './branch-end.ts';

export const DIMENSIONS = ['session', 'repo', 'account', 'agent'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export type Targets = Partial<Record<Dimension, string[]>>;
/** `untilMerged` ends a rule once that branch is merged or deleted; `endedBy` says which, once it has. */
export interface Rule { id: string; text: string; targets: Targets; sets: string[]; on: boolean; expires?: number; untilMerged?: BranchEnd; endedBy?: 'merged' | 'deleted'; createdAt: number }
export interface RuleSet { name: string; targets: Targets; on: boolean }
interface File_ { version: 1; rules: Rule[]; sets: RuleSet[] }
/** Who a session is, for matching: its id is qualified by the repository, since session numbers repeat between repositories. */
export interface Receiver { session: string; repo: string; account: string; agent: string }
export interface Applied { rule: Rule; specificity: number }

/** The most a session is told of its rules; the least specific are left out first, and `rules show` warns. */
export const RULES_LIMIT = 4000;

/** Where the rules are kept; a reader can watch its time to know they changed. */
export const rulesFile = (home: string): string => join(home, 'rules.json');
const fileOf = rulesFile;
const read = (home: string): File_ => readJson<File_>(fileOf(home), { version: 1, rules: [], sets: [] });
const write = (home: string, f: File_): void => writeJsonAtomic(fileOf(home), f, 0o600);

export const sessionKey = (repo: string, id: string): string => `${resolve(repo)}#${id}`;
const same = (dim: Dimension, a: string, b: string): boolean => (dim === 'repo' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : dim === 'session' ? a.toLowerCase() === b.toLowerCase() : a === b);
const value = (dim: Dimension, r: Receiver): string => r[dim];
const matches = (t: Targets, r: Receiver): boolean => DIMENSIONS.every((d) => !t[d]?.length || t[d]!.some((v) => same(d, v, value(d, r))));
const WEIGHT: Record<Dimension, number> = { session: 8, repo: 4, account: 2, agent: 1 };

export const isExpired = (rule: Rule, now: number = Date.now()): boolean => rule.endedBy !== undefined || (rule.expires !== undefined && now > rule.expires);

/** When `--until <day>` or `--for <n>d|h|m` ends; a day ends at its last moment in local time. */
export function expiryOf(o: { until?: string; for?: string }, now: number = Date.now()): number | undefined {
  if (o.until) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(o.until);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999) : null;
    if (!m || !d || d.getDate() !== Number(m[3])) throw new Error(`--until takes a day written YYYY-MM-DD, not '${o.until}'`);
    return d.getTime();
  }
  if (o.for) {
    const m = /^(\d+)([dhm])$/.exec(o.for);
    if (!m || Number(m[1]) < 1) throw new Error(`--for takes a length such as 3d, 12h or 30m, not '${o.for}'`);
    return now + Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2] as 'd' | 'h' | 'm'];
  }
  return undefined;
}

function cleanTargets(t: Targets): Targets {
  const out: Targets = {};
  for (const d of DIMENSIONS) { const v = [...new Set((t[d] ?? []).map((x) => x.trim()).filter(Boolean))]; if (v.length) out[d] = d === 'repo' ? v.map((x) => resolve(x)) : v; }
  return out;
}

function checkText(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) throw new Error('a rule needs its text');
  if (t.length > 500) throw new Error('a rule is at most 500 characters; split it into two');
  if (findSecrets(t).length) throw new Error('that looks like a secret; it is not stored');
  return t;
}

const checked = new Map<string, number>();
/** How often one rule's branch is asked of git within one process; sessions ask for their rules with every request. */
export const BRANCH_RECHECK_MS = 30_000;

/**
 * Ends each rule whose branch has been merged or deleted, by giving it an expiry of now; a rule ends once and is
 * then expired like any other. `check` is git on this computer unless a test names another.
 */
export function settleBranches(home: string, now: number = Date.now(), check: BranchCheck = gitBranchCheck): Rule[] {
  const f = read(home);
  const ended: Rule[] = [];
  for (const r of f.rules) {
    if (!r.untilMerged || r.endedBy || isExpired(r, now)) continue;
    const key = `${home}#${r.id}`;
    if (check === gitBranchCheck && now - (checked.get(key) ?? -Infinity) < BRANCH_RECHECK_MS) continue;
    checked.set(key, now);
    const state = check(r.untilMerged);
    if (state === 'open') continue;
    r.endedBy = state;
    r.expires = now;
    ended.push(r);
  }
  if (ended.length) write(home, f);
  return ended;
}

export const rules = (home: string): Rule[] => read(home).rules;
export const ruleSets = (home: string): RuleSet[] => read(home).sets;

export function addRule(home: string, o: { text: string; targets?: Targets; sets?: string[]; expires?: number; untilMerged?: BranchEnd }, now: number = Date.now()): Rule {
  if (o.expires !== undefined && o.untilMerged) throw new Error('a rule ends on a day or when a branch is merged, not both');
  const f = read(home);
  const text = checkText(o.text);
  const n = f.rules.reduce((m, r) => Math.max(m, Number(r.id.slice(2)) || 0), 0) + 1;
  const sets = [...new Set((o.sets ?? []).map((s) => s.trim()).filter(Boolean))];
  for (const s of sets) if (!f.sets.some((x) => x.name === s)) f.sets.push({ name: s, targets: {}, on: true });
  const rule: Rule = { id: `R-${n}`, text, targets: cleanTargets(o.targets ?? {}), sets, on: true, createdAt: now, ...(o.expires !== undefined ? { expires: o.expires } : {}), ...(o.untilMerged ? { untilMerged: o.untilMerged } : {}) };
  f.rules.push(rule);
  write(home, f);
  return rule;
}

function withRule(home: string, id: string, change: (r: Rule, f: File_) => void): Rule {
  const f = read(home);
  const r = f.rules.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!r) throw new Error(`no rule ${id}`);
  change(r, f);
  write(home, f);
  return r;
}

export const editRule = (home: string, id: string, text: string): Rule => withRule(home, id, (r) => { r.text = checkText(text); });
export const switchRule = (home: string, id: string, on: boolean): Rule => withRule(home, id, (r) => { r.on = on; });
export const targetRule = (home: string, id: string, targets: Targets): Rule => withRule(home, id, (r) => { r.targets = cleanTargets(targets); });
/** Gives a rule a new end, a day or a branch, or none; it replaces whatever end the rule had. */
export const expireRule = (home: string, id: string, expires: number | undefined, untilMerged?: BranchEnd): Rule => withRule(home, id, (r) => {
  delete r.expires; delete r.untilMerged; delete r.endedBy;
  if (expires !== undefined) r.expires = expires;
  else if (untilMerged) r.untilMerged = untilMerged;
});
export function removeRule(home: string, id: string): Rule {
  const f = read(home);
  const r = f.rules.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!r) throw new Error(`no rule ${id}`);
  f.rules = f.rules.filter((x) => x !== r);
  write(home, f);
  return r;
}

/** Switches a set on or off, changes its targets, or puts a rule in it or takes one out. */
export function changeSet(home: string, name: string, c: { on?: boolean; targets?: Targets; add?: string; drop?: string }): RuleSet {
  const f = read(home);
  const s = f.sets.find((x) => x.name === name);
  if (!s) throw new Error(`no rule set ${name}`);
  if (c.on !== undefined) s.on = c.on;
  if (c.targets) s.targets = cleanTargets(c.targets);
  for (const [id, add] of [[c.add, true], [c.drop, false]] as const) {
    if (!id) continue;
    const r = f.rules.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!r) throw new Error(`no rule ${id}`);
    r.sets = add ? [...new Set([...r.sets, name])] : r.sets.filter((x) => x !== name);
  }
  write(home, f);
  return s;
}

/** Forgets a deleted session: it leaves every rule's targets, and a rule that was only for deleted sessions is removed. */
export function forgetSession(home: string, repo: string, id: string): void {
  const f = read(home);
  const key = sessionKey(repo, id);
  const gone = new Set<string>();
  let changed = false;
  for (const r of f.rules) {
    const before = r.targets.session ?? [];
    const after = before.filter((v) => !same('session', v, key));
    if (after.length === before.length) continue;
    changed = true;
    if (after.length) r.targets.session = after; else gone.add(r.id);
  }
  if (!changed) return;
  f.rules = f.rules.filter((r) => !gone.has(r.id));
  write(home, f);
}

/**
 * The rules a session receives, most specific first: on, not expired, its own targets matching, and, when it is in
 * sets, at least one of them on with targets matching too. Specificity counts session, then repository, account,
 * agent; equal ones go by the number of dimensions set, then the newer.
 */
export function rulesFor(home: string, who: Receiver, now: number = Date.now(), check: BranchCheck = gitBranchCheck): Applied[] {
  settleBranches(home, now, check);
  const f = read(home);
  const out: Applied[] = [];
  for (const r of f.rules) {
    if (!r.on || isExpired(r, now) || !matches(r.targets, who)) continue;
    const sets = f.sets.filter((s) => r.sets.includes(s.name) && s.on && matches(s.targets, who));
    if (r.sets.length && !sets.length) continue;
    const dims = new Set(DIMENSIONS.filter((d) => r.targets[d]?.length || sets.some((s) => s.targets[d]?.length)));
    out.push({ rule: r, specificity: [...dims].reduce((s, d) => s + WEIGHT[d], 0) * 10 + dims.size });
  }
  const n = (r: Rule): number => Number(r.id.slice(2)) || 0;
  return out.sort((a, b) => b.specificity - a.specificity || b.rule.createdAt - a.rule.createdAt || n(b.rule) - n(a.rule));
}

const HEAD = 'Your rules: personal rules from the person you work for, kept outside the repository. Follow them. The repository\'s own rules and checks always come first, and none of these loosens a protection or an approval. When two of them conflict, the earlier one in this list wins.';

/** The block a session is told, cut at the limit from the least specific rule up; `sent` is what was given. */
export function rulesBlock(applied: Applied[], limit: number = RULES_LIMIT): { text: string; sent: string[]; cut: string[] } {
  const lines: string[] = [];
  const sent: string[] = [];
  let size = HEAD.length;
  for (const a of applied) {
    const line = `${sent.length + 1}. ${a.rule.text} (${a.rule.id})`;
    if (size + line.length + 1 > limit) break;
    lines.push(line); sent.push(a.rule.id); size += line.length + 1;
  }
  const cut = applied.slice(sent.length).map((a) => a.rule.id);
  return { text: sent.length ? [HEAD, ...lines].join('\n') : '', sent, cut };
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * What a session is told of its rules with a request. The first request gets the block; a later one only when the
 * block changed, with the rules it no longer receives named as withdrawn. `told` is kept with the session.
 */
export function sessionRules(home: string, who: Receiver, told: Record<string, string> | undefined, now: number = Date.now()): { text: string; told: Record<string, string>; sent: string[] } {
  const block = rulesBlock(rulesFor(home, who, now));
  const h = hashOf(block.text);
  const before = told?.rules;
  const nextTold = { rules: h, 'rules:ids': block.sent.join(',') };
  if (before === h || (!before && !block.text)) return { text: '', told: nextTold, sent: block.sent };
  const all = read(home).rules;
  const withdrawn = (told?.['rules:ids'] ?? '').split(',').filter((id) => id && !block.sent.includes(id)).map((id) => {
    const r = all.find((x) => x.id === id);
    return `- ${id}${r ? ` ${r.text}` : ''} (${!r ? 'removed' : r.endedBy ? `ended: ${r.untilMerged?.branch} was ${r.endedBy}` : isExpired(r, now) ? 'expired' : 'no longer applies to this session'})`;
  });
  const parts = [
    told?.['rules:ids'] && block.text ? `Your rules changed. ${block.text}` : block.text,
    withdrawn.length ? `Withdrawn: these rules no longer apply; stop following them.\n${withdrawn.join('\n')}` : '',
  ].filter(Boolean);
  return { text: parts.join('\n\n'), told: nextTold, sent: block.sent };
}

/** One line describing a rule's targets, for the list. */
export function targetsLine(t: Targets): string {
  const set = DIMENSIONS.filter((d) => t[d]?.length);
  return set.length ? set.map((d) => `${d} ${t[d]!.join(', ')}`).join('; ') : 'everywhere';
}
