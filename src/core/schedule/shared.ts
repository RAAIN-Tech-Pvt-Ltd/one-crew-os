/**
 * Ready-made jobs people make themselves: for one person, for a department or for everyone. Shared ones are kept with
 * the repository (on a company server, with the company's records). An owner or administrator shares with everyone, who
 * leads a department shares with it, and anyone else's waits for one of them. A shared one holds no secret, no account
 * and no email address. Fields can be locked: a job made from it keeps them as they are.
 */
import { join } from 'node:path';
import { sameDepartment } from '../company/department-list.ts';
import { departments } from '../company/departments.ts';
import { hasRegistry, resolve } from '../company/people.ts';
import { findSecrets } from '../standards/secrets.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { answersFor, fill, KINDS, LIBRARY, wordsOf, type Question, type Ready } from './library.ts';
import { CHECKS, parseCadence } from './schedule.ts';

export const LOCKABLE = ['task', 'mode', 'budget', 'at'] as const;
export type Locked = (typeof LOCKABLE)[number];
export interface Shared extends Ready {
  by?: string;
  /** Who it is for: `me`, `everyone` or a department id. */
  audience: string;
  state: 'shared' | 'waiting';
  locked?: readonly Locked[];
}
export interface Listed extends Ready { from: 'built-in' | 'company' | 'mine'; words: string; by?: string; audience?: string; waiting?: boolean; locked?: readonly Locked[]; hidden?: boolean; mayChange?: boolean; mayShare?: boolean }
interface Company { templates: Shared[]; hidden: string[] }

export interface Place { root: string; home: string; who?: string }
const companyFile = (root: string): string => join(root, '.onecrew', 'job-library.json');
const ownFile = (p: Place): string => {
  if (p.who !== undefined && !/^[\w.@-]{1,64}$/.test(p.who)) throw new Error('not an employee id');
  return join(p.home, 'job-library', `${p.who ?? '_this-computer'}.json`);
};
const company = (root: string): Company => { const c = readRecord<Partial<Company>>(companyFile(root), {}); return { templates: c.templates ?? [], hidden: c.hidden ?? [] }; };
const own = (p: Place): Shared[] => readRecord<Shared[]>(ownFile(p), []);

interface Asker { boss: boolean; department?: string; leads: string[] }
function asker(p: Place): Asker {
  if (!hasRegistry(p.root)) return { boss: true, leads: [] };
  const r = p.who === undefined ? undefined : resolve(p.root, p.who);
  if (!r || r.employee.status !== 'active') return { boss: false, leads: [] };
  return { boss: r.authority === 'company_owner' || r.authority === 'system_administrator', department: r.employee.department, leads: departments(p.root).filter((d) => d.lead === p.who).map((d) => d.id) };
}
const mayShareWith = (a: Asker, audience: string): boolean => a.boss || a.leads.some((d) => sameDepartment(d, audience));
const isFor = (a: Asker, t: Shared): boolean => t.state === 'shared' && (t.audience === 'everyone' || (a.department !== undefined && sameDepartment(a.department, t.audience)));

/** Everything this person can choose from: their own, the company's for them, and the built-in ones the company did not hide. */
export function library(p: Place): Listed[] {
  const c = company(p.root), a = asker(p);
  return [
    ...own(p).map((t) => ({ ...t, from: 'mine' as const, words: wordsOf(t), mayChange: true })),
    ...c.templates.filter((t) => mayShareWith(a, t.audience) || (p.who !== undefined && t.by === p.who) || isFor(a, t))
      .map(({ state, ...t }) => ({ ...t, from: 'company' as const, words: wordsOf(t), ...(state === 'waiting' ? { waiting: true } : {}), mayChange: mayShareWith(a, t.audience) || (p.who !== undefined && t.by === p.who), mayShare: mayShareWith(a, t.audience) })),
    ...LIBRARY.filter((t) => a.boss || !c.hidden.includes(t.name)).map((t) => ({ ...t, from: 'built-in' as const, words: wordsOf(t), ...(c.hidden.includes(t.name) ? { hidden: true } : {}) })),
  ];
}
export function ready(p: Place, name: string): Listed {
  const t = library(p).find((x) => x.name === name);
  if (!t) throw new Error(`there is no ready-made job '${name}'`);
  return t;
}
/** Who one can be shared with, and whether that waits for somebody's yes. */
export function audiences(p: Place): { id: string; name: string; waits: boolean }[] {
  const a = asker(p), units = hasRegistry(p.root) ? departments(p.root) : [];
  return [{ id: 'everyone', name: units.length ? 'Everyone in the company' : 'Everyone who uses this repository', waits: !a.boss }, ...units.map((d) => ({ id: d.id, name: d.name, waits: !mayShareWith(a, d.id) }))];
}
export const mayHide = (p: Place): boolean => asker(p).boss;

export const slug = (title: string): string => title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34).replace(/-+$/, '');
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
export interface Draft { name?: string; title: string; gives?: string; kind: Ready['kind']; task: string; at: string; budget: number; mode?: Ready['mode']; check?: string; departments?: readonly string[]; questions?: readonly Question[]; locked?: readonly string[] }

function checked(d: Draft, shared: boolean): Omit<Shared, 'audience' | 'state'> {
  const title = d.title.trim(), task = d.task.trim();
  if (!title || title.length > 80) throw new Error('give it a name of 1 to 80 characters');
  if (!KINDS.includes(d.kind)) throw new Error(`the kind is ${KINDS.join(', ')}`);
  if ((d.kind === 'agent' || d.kind === 'briefing') && !task) throw new Error('say what it does');
  if (task.length > 3_500) throw new Error('the task is at most 3500 characters');
  if (d.kind === 'check' && !(d.check && d.check in CHECKS)) throw new Error('choose the check');
  if (!(d.budget >= 0)) throw new Error('the spending limit is an amount');
  parseCadence(d.at);
  const known = new Map((d.questions ?? []).map((q) => [q.name, q]));
  // Each {word} in the task is a question; one nobody described asks for a text.
  const questions = [...new Set([...task.matchAll(/\{([a-z]\w{0,30})\}/g)].map((m) => m[1]!))].map((n): Question => known.get(n) ?? { name: n, label: n.charAt(0).toUpperCase() + n.slice(1).replace(/_/g, ' '), kind: 'text' });
  const gives = d.gives?.trim() || title;
  if (shared) {
    const text = JSON.stringify([title, gives, task, questions]);
    if (findSecrets(text).length) throw new Error('it holds what looks like a password or key, so it is not shared');
    if (EMAIL.test(text)) throw new Error('it holds an email address, so it is not shared. Ask for it with a question instead: write {person} where it goes');
  }
  const locked = LOCKABLE.filter((k) => d.locked?.includes(k)), name = d.name ?? slug(title);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error('give it a name with letters or digits');
  return { name, title, gives, sample: [], departments: d.departments ?? [], kind: d.kind, needs: d.kind === 'briefing' ? [] : ['repository'], at: d.at, budget: d.budget, ...(d.mode ? { mode: d.mode } : {}), ...(d.check ? { check: d.check } : {}), questions, task, ...(locked.length ? { locked } : {}) };
}

/** Saves one, for the person or to share. Says what happens next. */
export function saveReady(p: Place, d: Draft, audience: string): string {
  const t = { ...checked(d, audience !== 'me'), ...(p.who ? { by: p.who } : {}) }, title = t.title;
  if (LIBRARY.some((x) => x.name === t.name)) t.name = `${t.name.slice(0, 35)}-own`;
  if (audience === 'me') {
    writeJsonAtomic(ownFile(p), [...own(p).filter((x) => x.name !== t.name), { ...t, audience, state: 'shared' }], 0o600);
    return `${title} is saved under Templates, for you.`;
  }
  const to = audiences(p).find((x) => x.id === audience);
  if (!to) throw new Error('choose who it is for');
  const c = company(p.root), had = c.templates.find((x) => x.name === t.name);
  if (had && (p.who === undefined || had.by !== p.who) && !mayShareWith(asker(p), had.audience)) throw new Error(`there is already a shared ${title}; give yours another name`);
  const state = to.waits ? 'waiting' : 'shared';
  writeJsonAtomic(companyFile(p.root), { ...c, templates: [...c.templates.filter((x) => x.name !== t.name), { ...t, departments: audience === 'everyone' ? t.departments : [audience], audience, state }] });
  return to.waits ? `${title} waits for an owner, or the lead of the department, to share it.` : `${title} is shared: ${to.name}.`;
}
/** Lets others use one that waited. */
export function approveReady(p: Place, name: string): string {
  const c = company(p.root), t = c.templates.find((x) => x.name === name);
  if (!t) throw new Error(`there is no shared '${name}'`);
  if (!mayShareWith(asker(p), t.audience)) throw new Error('refused: an owner, an administrator or the lead of the department shares it');
  writeJsonAtomic(companyFile(p.root), { ...c, templates: c.templates.map((x) => (x.name === name ? { ...x, state: 'shared' } : x)) });
  return `${t.title} is shared.`;
}
/** Takes one away. Jobs made from it go on as they are. */
export function removeReady(p: Place, name: string): string {
  const mine = own(p);
  if (mine.some((x) => x.name === name)) { writeJsonAtomic(ownFile(p), mine.filter((x) => x.name !== name), 0o600); return 'Removed. Jobs made from it go on.'; }
  const c = company(p.root), t = c.templates.find((x) => x.name === name);
  if (!t) throw new Error('a built-in one is not removed; hide it instead');
  if ((p.who === undefined || t.by !== p.who) && !mayShareWith(asker(p), t.audience)) throw new Error('refused: who made it, an owner or an administrator removes it');
  writeJsonAtomic(companyFile(p.root), { ...c, templates: c.templates.filter((x) => x.name !== name) });
  return 'Removed for everyone. Jobs made from it go on.';
}
export function hideReady(p: Place, name: string, hide: boolean): string {
  if (!mayHide(p)) throw new Error('refused: an owner or an administrator hides one');
  if (!LIBRARY.some((x) => x.name === name)) throw new Error(`there is no built-in '${name}'`);
  const c = company(p.root);
  writeJsonAtomic(companyFile(p.root), { ...c, hidden: [...c.hidden.filter((x) => x !== name), ...(hide ? [name] : [])] });
  return hide ? 'Hidden from everyone else.' : 'Shown to everyone again.';
}

export interface Made { name: string; words: string; answers: Record<string, string> }
/** What a job made from a ready-made one starts as; what a person changes is laid over it, except what is locked. */
export interface Start { title: string; kind: Ready['kind']; task: string; at: string; budget: number; mode?: Ready['mode']; check?: string; made: Made }
export function startFrom(t: Listed, given: Readonly<Record<string, unknown>>, over: { title?: string; at?: string; budget?: number; mode?: string } = {}): Start {
  if (t.waiting && !t.mayChange) throw new Error('it is not shared yet');
  const kept = (k: Locked): boolean => t.locked?.includes(k) === true, mode = kept('mode') || !over.mode ? t.mode : over.mode as NonNullable<Ready['mode']>;
  return {
    title: over.title?.trim() || t.title, kind: t.kind, task: fill(t, given), at: kept('at') || !over.at ? t.at : over.at, budget: kept('budget') || over.budget === undefined ? t.budget : over.budget,
    ...(mode ? { mode } : {}), ...(t.check ? { check: t.check } : {}), made: { name: t.name, words: t.words, answers: answersFor(t, given) },
  };
}
/** The new wording for a job whose ready-made one changed since; nothing when it did not, or when it now asks something else. */
export function newerWords(all: readonly Listed[], made: Made | undefined): string | undefined {
  const t = made && all.find((x) => x.name === made.name);
  if (!t || t.words === made.words) return undefined;
  try { return fill(t, made.answers); } catch { return undefined; }
}
/** Refuses to change what the ready-made one keeps. */
export function keepLocked(all: readonly Listed[], made: Pick<Made, 'name'> | undefined, changed: readonly string[]): void {
  const t = made && all.find((x) => x.name === made.name), no = t?.mayShare ? [] : (t?.locked ?? []).filter((k) => changed.includes(k));
  if (no.length) throw new Error(`the company keeps this as it is for jobs made from ${t!.title}: ${no.map((k) => ({ task: 'the task', mode: 'what it leaves', budget: 'the spending limit', at: 'the time' })[k]).join(', ')}`);
}
