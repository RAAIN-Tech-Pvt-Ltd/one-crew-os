import { readNamed } from '../named-file.ts';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Claim, Item, Queue, Status } from './model.ts';
import { clean, isDay } from './model.ts';
import { recommend } from './next.ts';
import type { Exec, GithubOptions } from './sources.ts';
import { fetchGithub, mergeImported, parseChecklist } from './sources.ts';
import type { SyncStats } from './sources.ts';
import { WorkError, safeText, setStatus, unmetDeps } from './store.ts';
import type { WorkStore } from './store.ts';
import { freeShared, sharedClaims, takeShared, withShared } from './shared-claims.ts';

export interface Actor {
  session: string;
  agent: string;
}

function find(q: Queue, id: string): Item {
  const item = q.items[id] ?? q.items[`gh-${id.replace(/^#/, '')}`] ?? q.items[id.toUpperCase()];
  if (!item) throw new WorkError(`no item '${id}'. ${q.order.length ? `Items: ${q.order.slice(0, 8).join(', ')}${q.order.length > 8 ? ', ...' : ''}` : 'The work map is empty: onecrew work add "<title>"'}`);
  return item;
}

/** A due day as YYYY-MM-DD, a real calendar day; anything else is refused. */
export function dueDay(text: string): string {
  if (!isDay(text.trim())) throw new WorkError(`a due date is a day written YYYY-MM-DD, not '${text}'`);
  return text.trim();
}

export function addItem(store: WorkStore, who: Actor, o: { title: string; depends?: string[]; after?: string; priority?: number; labels?: string[]; due?: string }): Item {
  const title = safeText(o.title, 160, 'the title');
  if (!title) throw new WorkError('an item needs a title');
  const due = o.due ? dueDay(o.due) : undefined;
  return store.mutate(who.session, { kind: 'add', text: title }, (q) => {
    const id = store.newId(q);
    for (const d of o.depends ?? []) find(q, d);
    const item: Item = {
      id, title, status: 'todo', priority: Math.min(3, Math.max(0, o.priority ?? 2)), source: 'manual',
      dependsOn: (o.depends ?? []).map((d) => find(q, d).id), labels: (o.labels ?? []).map((l) => clean(l, 40)), createdAt: Date.now(), updatedAt: Date.now(),
      ...(due ? { due } : {}),
    };
    q.items[id] = item;
    const at = o.after ? q.order.indexOf(find(q, o.after).id) : -1;
    if (at >= 0) q.order.splice(at + 1, 0, id); else q.order.push(id);
    return item;
  });
}

export function moveItem(store: WorkStore, who: Actor, id: string, where: 'top' | 'up' | 'down' | 'bottom' | { after: string }): void {
  store.mutate(who.session, { kind: 'move', item: id, text: typeof where === 'string' ? where : `after ${where.after}` }, (q) => {
    const item = find(q, id);
    const i = q.order.indexOf(item.id);
    q.order.splice(i, 1);
    let to: number;
    if (where === 'top') to = 0;
    else if (where === 'bottom') to = q.order.length;
    else if (where === 'up') to = Math.max(0, i - 1);
    else if (where === 'down') to = Math.min(q.order.length, i + 1);
    else to = q.order.indexOf(find(q, where.after).id) + 1;
    q.order.splice(to, 0, item.id);
  });
}

/** The item `who` may start, or why not: one another session holds, one that is finished, or one that waits on others. */
function startable(q: Queue, who: Actor, id: string | undefined, take: boolean | undefined, now: number): Item {
  const target = id ? find(q, id) : recommend(q, who.session).item;
  if (!target) throw new WorkError('nothing is ready to start; onecrew next says why');
  if (target.status === 'done' || target.status === 'dropped') throw new WorkError(`${target.id} is ${target.status}`);
  if (target.claim && target.claim.session !== who.session && !take) {
    throw new WorkError(`${target.id} is held by ${target.claim.agent} session ${target.claim.session.slice(0, 8)} (active ${Math.round((now - target.claim.heartbeat) / 60000)} min ago). Pick another, or take it over with --take.`);
  }
  const unmet = unmetDeps(q, target);
  if (unmet.length && !take) throw new WorkError(`${target.id} waits on ${unmet.join(', ')}. Do those first, or use --take to start anyway.`);
  return target;
}

/**
 * Claims an item for this session. Refuses an item another session holds, and one waiting on unfinished dependencies.
 * With shared claims on, the item is taken on origin first, so an item held on another computer is refused too.
 */
export function startItem(store: WorkStore, who: Actor, id: string | undefined, o: { take?: boolean; branch?: string; now?: number } = {}): Item {
  const now = o.now ?? Date.now();
  let wanted = id;
  let shared = false;
  const before = store.load();
  if (before.sharedClaims) {
    // Outside the lock, because it asks the network; the same checks run again under it.
    wanted = startable(id ? before : withShared(store.root, before, who.session), who, id, o.take, now).id;
    shared = takeShared(store.root, wanted, { session: who.session, agent: who.agent, at: now, heartbeat: now }, o.take === true);
  }
  const item = store.mutate(who.session, null, (q) => {
    const target = startable(q, who, wanted, o.take, now);
    target.claim = { session: who.session, agent: who.agent, at: now, heartbeat: now };
    if (shared) target.shared = true;
    target.status = 'in-progress';
    target.updatedAt = now;
    if (o.branch) target.branch = o.branch;
    delete target.blockedReason;
    return { ...target };
  });
  // The journal line is written after the claim, naming the item.
  store.mutate(who.session, { kind: 'start', item: item.id, text: item.title }, () => undefined);
  ensureBrief(store, item);
  return item;
}

/** Frees on origin every item whose claim is gone here. One that origin does not answer for is tried again next time. */
export function freeSharedClaims(store: WorkStore, session: string): string[] {
  const left = Object.values(store.load().items).filter((i) => i.shared && !i.claim);
  const freed = left.filter((i) => freeShared(store.root, i.id)).map((i) => i.id);
  if (freed.length) store.mutate(session, null, (q) => { for (const id of freed) if (!q.items[id]?.claim) delete q.items[id]?.shared; });
  return left.map((i) => i.id).filter((id) => !freed.includes(id));
}

/** Turns shared claims on or off for everyone who uses this work map; items held now are shared as they are. */
export function shareClaims(store: WorkStore, who: Actor, on: boolean): void {
  const held = Object.values(store.load().items).filter((i) => i.claim);
  if (on) sharedClaims(store.root); // origin has to answer before anyone relies on it
  const shared = on ? held.filter((i) => takeShared(store.root, i.id, i.claim as Claim, false)).map((i) => i.id) : [];
  if (!on) for (const i of held) if (i.shared) freeShared(store.root, i.id);
  store.mutate(who.session, { kind: 'claims', text: on ? 'shared' : 'not shared' }, (q) => {
    if (on) q.sharedClaims = true; else delete q.sharedClaims;
    for (const i of Object.values(q.items)) if (shared.includes(i.id)) i.shared = true; else if (!on) delete i.shared;
  });
}

/** The per-item notes file: human and agent context that does not belong in the tracker. */
export function ensureBrief(store: WorkStore, item: Item): string {
  const file = store.itemPath(item.id);
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `# ${item.id}: ${item.title}\n\n${item.ref ? `Source: ${item.ref}\n\n` : ''}## Goal\n\n**missing**\n\n## Acceptance\n\n**missing**\n\n## Notes\n\n`);
  }
  return file;
}

function mine(q: Queue, who: Actor, id?: string): Item {
  if (id) return find(q, id);
  const held = Object.values(q.items).filter((i) => i.claim?.session === who.session && i.status !== 'done' && i.status !== 'dropped');
  if (held.length === 1) return held[0] as Item;
  throw new WorkError(held.length ? `this session holds several items (${held.map((i) => i.id).join(', ')}); say which` : 'this session holds no item; start one with onecrew work start');
}

export function noteItem(store: WorkStore, who: Actor, text: string, id?: string): string {
  const note = safeText(text, 500, 'the note');
  const item = store.mutate(who.session, { kind: 'note', text: note }, (q) => {
    const t = mine(q, who, id);
    if (t.claim?.session === who.session) t.claim.heartbeat = Date.now();
    t.updatedAt = Date.now();
    return { ...t };
  });
  const file = ensureBrief(store, item);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\s*$/, '') + `\n- ${new Date().toISOString().slice(0, 16)}Z ${who.agent} ${who.session.slice(0, 6)}: ${note}\n`);
  return item.id;
}

export function blockItem(store: WorkStore, who: Actor, id: string, reason: string): void {
  const why = safeText(reason, 200, 'the reason');
  store.mutate(who.session, { kind: 'block', item: id, text: why }, (q) => {
    const t = find(q, id);
    t.status = 'blocked'; t.blockedReason = why; t.updatedAt = Date.now();
  });
}

export function unblockItem(store: WorkStore, who: Actor, id: string): void {
  store.mutate(who.session, { kind: 'unblock', item: id }, (q) => {
    const t = find(q, id);
    t.status = t.claim ? 'in-progress' : 'todo'; delete t.blockedReason; t.updatedAt = Date.now();
  });
}

/** Sets or clears the day an item is due. */
export function setDue(store: WorkStore, who: Actor, id: string, due: string | null): Item {
  const day = due === null ? null : dueDay(due);
  return store.mutate(who.session, { kind: 'due', item: id, text: day ?? 'none' }, (q) => {
    const t = find(q, id);
    if (day) t.due = day; else delete t.due;
    t.updatedAt = Date.now();
    return t;
  });
}

/** Marks one item sensitive: routing may use only a local model for it, and holding the flag is recorded. */
export function markSensitive(store: WorkStore, who: Actor, id: string, on = true): Item {
  return store.mutate(who.session, { kind: 'sensitive', item: id, text: on ? 'on' : 'off' }, (q) => {
    const t = find(q, id);
    if (on) t.sensitive = true; else delete t.sensitive;
    t.updatedAt = Date.now();
    return t;
  });
}

export interface Evidence {
  checks: 'pass' | 'fail' | 'skipped';
  summary: string;
}

/** An item is done only with evidence: checks that ran and passed, or a forced override that says why and is recorded. */
export function doneItem(store: WorkStore, who: Actor, id: string | undefined, evidence: Evidence, force?: string): Item {
  if (evidence.checks === 'fail' && !force) throw new WorkError(`the checks fail, so the item is not marked done:\n${evidence.summary}\nFix them, or override with --force "<reason>" (the reason is recorded).`);
  if (evidence.checks === 'skipped' && !force && evidence.summary !== 'no checks configured') throw new WorkError('no checks ran, so there is no evidence. Run them, or use --force "<reason>".');
  const done = store.mutate(who.session, { kind: 'done', ...(id ? { item: id } : {}), text: force ? `forced: ${force}` : evidence.summary }, (q) => {
    const t = mine(q, who, id);
    setStatus(t, 'done', Date.now());
    delete t.claim;
    t.evidence = { checks: evidence.checks, at: Date.now(), summary: clean(evidence.summary, 300), ...(force ? { forced: safeText(force, 200, 'the reason') } : {}) };
    return { ...t };
  });
  freeSharedClaims(store, who.session);
  return done;
}

export function dropItem(store: WorkStore, who: Actor, id: string, reason: string): void {
  const why = safeText(reason, 200, 'the reason');
  store.mutate(who.session, { kind: 'drop', item: id, text: why }, (q) => {
    const t = find(q, id);
    setStatus(t, 'dropped', Date.now()); t.blockedReason = why; delete t.claim;
  });
  freeSharedClaims(store, who.session);
}

export function releaseItem(store: WorkStore, who: Actor, id?: string): string {
  const released = store.mutate(who.session, { kind: 'release', ...(id ? { item: id } : {}) }, (q) => {
    const t = mine(q, who, id);
    delete t.claim;
    if (t.status === 'in-progress') t.status = 'todo';
    t.updatedAt = Date.now();
    return t.id;
  });
  freeSharedClaims(store, who.session);
  return released;
}

export function syncGithub(store: WorkStore, who: Actor, cwd: string, o: GithubOptions, exec?: Exec): SyncStats & { repo: string } {
  const { repo, open, closed } = fetchGithub(cwd, o, exec);
  let stats!: SyncStats;
  store.mutate(who.session, { kind: 'sync', text: `github ${repo}: ${open.length} open` }, (q) => {
    stats = mergeImported(q, repo, open, closed, Date.now());
    if (o.labels) q.sync = { ...(q.sync as NonNullable<Queue['sync']>), labels: o.labels };
    if (o.assignee) q.sync = { ...(q.sync as NonNullable<Queue['sync']>), assignee: o.assignee };
  });
  return { ...stats, repo };
}

export function importChecklist(store: WorkStore, who: Actor, file: string): { added: number; done: number } {
  const abs = resolve(store.root, file);
  const items = parseChecklist(readNamed(abs), file.replace(/\\/g, '/'));
  let added = 0;
  let doneCount = 0;
  store.mutate(who.session, { kind: 'import', text: `${file}: ${items.length} item(s)` }, (q) => {
    for (const it of items) {
      if (Object.values(q.items).some((i) => i.key === it.key)) continue;
      const id = store.newId(q);
      const status: Status = it.done ? 'done' : 'todo';
      q.items[id] = { id, title: it.title, status, priority: 2, source: 'markdown', key: it.key, ref: file, dependsOn: [], labels: [], createdAt: Date.now(), updatedAt: Date.now(), ...(it.done ? { doneAt: Date.now() } : {}) };
      q.order.push(id);
      added++;
      if (it.done) doneCount++;
    }
  });
  return { added, done: doneCount };
}
