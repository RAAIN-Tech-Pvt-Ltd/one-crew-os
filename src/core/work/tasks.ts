/**
 * One list of tasks. `tasks.md` in the work folder is where people write them by hand, the work map holds their order and
 * who has them, and GitHub issues mirror them. Each side remembers what both last agreed on, so a change made on one side
 * goes to the others, and a change made on both is reported and left alone.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { clean, type Item, type Queue } from './model.ts';
import { mergeImported, type Exec, type Imported, type SyncStats } from './sources.ts';
import { entryNamed, safeText, setStatus, type WorkStore } from './store.ts';
import type { Actor } from './ops.ts';

export const TASKS_FILE = 'tasks.md';

/** The task list of a work folder, under whatever letter case a person gave it. */
export function tasksPath(dir: string): string {
  return join(dir, entryNamed(dir, TASKS_FILE) ?? TASKS_FILE);
}
const HEADER = '# Tasks\n\n<!-- One task to a line: "- [ ] what to do". `onecrew work sync` numbers new ones and keeps GitHub in step. -->\n\n';
const LINE = /^(\s{0,3}[-*]\s+\[)([ xX])(\]\s+)(.+?)(?:\s+\((W-\d+|#\d+)\))?\s*$/;

const closed = (i: Item): boolean => i.status === 'done' || i.status === 'dropped';
const marker = (id: string): string => (id.startsWith('gh-') ? `#${id.slice(3)}` : id);
const idOf = (mark: string): string => (mark.startsWith('#') ? `gh-${mark.slice(1)}` : mark);

export interface FileStats { added: number; changed: number; conflicts: string[] }

/** Brings `tasks.md` and the work map to the same state. Nothing is ever deleted from either. */
export function syncTasksFile(store: WorkStore, who: Actor, now = Date.now()): FileStats {
  const file = tasksPath(store.dir);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : HEADER;
  const stats: FileStats = { added: 0, changed: 0, conflicts: [] };
  const known = store.exists() ? store.load() : null;
  if (!known && !existsSync(file)) return stats;
  store.mutate(who.session, null, (q) => {
    const listed = new Set<string>();
    const lines = before.replace(/\r\n/g, '\n').split('\n').map((line) => {
      const found = LINE.exec(line);
      if (!found) return line;
      const [, open, tick, middle, text, mark] = found;
      const written = { title: clean(text!, 160), done: tick !== ' ' };
      let item = mark ? q.items[idOf(mark)] : undefined;
      // A number nobody here knows, from another branch say, is left as written.
      if (mark && !item) return line;
      if (!item) {
        const title = safeText(text!, 160, `the task "${written.title.slice(0, 30)}"`);
        const same = Object.values(q.items).find((i) => i.title === title && !listed.has(i.id));
        item = same ?? { id: `W-${q.nextId++}`, title, status: written.done ? 'done' : 'todo', priority: 2, source: 'manual', dependsOn: [], labels: [], createdAt: now, updatedAt: now, ...(written.done ? { doneAt: now } : {}) };
        if (!same) { q.items[item.id] = item; q.order.push(item.id); stats.added++; }
        item.file = written;
      }
      listed.add(item.id);
      const base = item.file ?? written;
      const titleHere = written.title !== base.title;
      const titleThere = item.title !== base.title;
      if (titleHere && titleThere && written.title !== item.title) {
        stats.conflicts.push(`${marker(item.id)}: ${TASKS_FILE} says "${written.title}", the list says "${item.title}". Make them the same.`);
        return line;
      }
      if (titleHere) { item.title = written.title; item.updatedAt = now; stats.changed++; }
      if (written.done !== base.done && written.done !== closed(item)) {
        // A person ticking their own list is the record of it; no check ran, and the item says so.
        setStatus(item, written.done ? 'done' : 'todo', now);
        if (written.done) { delete item.claim; item.evidence = { checks: 'skipped', at: now, summary: `ticked in ${TASKS_FILE}` }; }
        stats.changed++;
      }
      item.file = { title: item.title, done: closed(item) };
      return `${open}${closed(item) ? 'x' : ' '}${middle}${item.title} (${marker(item.id)})`;
    });
    const missing = q.order.map((id) => q.items[id]!).filter((i) => i && !closed(i) && !listed.has(i.id));
    for (const i of missing) i.file = { title: i.title, done: false };
    while (missing.length && lines.at(-1) === '') lines.pop();
    const after = [...lines, ...missing.map((i) => `- [ ] ${i.title} (${marker(i.id)})`), ...(missing.length ? [''] : [])].join('\n');
    if (after !== before) { mkdirSync(store.dir, { recursive: true }); writeFileSync(file, after); }
  });
  return stats;
}

// ---- GitHub -------------------------------------------------------------------------------------------------------

export interface GithubSync extends SyncStats { repo: string; sent: number; conflicts: string[]; failed: string[] }

interface Push { id: string; args: string[]; agreed: { title: string; done: boolean } }

/**
 * Two-way: what changed here is sent to its issue, and what changed there comes here. `send` is false until the person
 * has agreed to writing to the repository; then only reading happens and what would be sent waits.
 */
export function syncGithubBoth(store: WorkStore, who: Actor, repo: string, open: Imported[], closedNumbers: number[], exec: Exec, send: boolean, now = Date.now()): GithubSync {
  const result: GithubSync = { repo, added: 0, updated: 0, closed: 0, cycles: [], sent: 0, conflicts: [], failed: [] };
  const pushes: Push[] = [];
  store.mutate(who.session, { kind: 'sync', text: `github ${repo}: ${open.length} open` }, (q) => {
    const waiting = new Set<string>();
    let incoming = open.map((i) => ({ ...i }));
    let shut = [...closedNumbers];
    for (const item of Object.values(q.items).filter((i) => i.key?.startsWith(`github:${repo}#`))) {
      const number = Number(item.id.slice(3));
      const remote = incoming.find((i) => i.number === number);
      const isShut = shut.includes(number);
      if (!remote && !isShut) continue;
      const base = item.gh ?? { title: remote?.title ?? item.title, done: isShut };
      if (remote && item.title !== base.title && item.title !== remote.title) {
        if (remote.title !== base.title) result.conflicts.push(`#${number}: GitHub says "${remote.title}", the list says "${item.title}". Make them the same.`);
        else pushes.push({ id: item.id, args: ['issue', 'edit', String(number), '-R', repo, '--title', item.title], agreed: { title: item.title, done: base.done } });
        waiting.add(item.id);
        remote.title = item.title;
      }
      if (remote && closed(item) && !base.done) {
        pushes.push({ id: item.id, args: ['issue', 'close', String(number), '-R', repo, '--reason', item.status === 'dropped' ? 'not planned' : 'completed'], agreed: { title: item.title, done: true } });
        waiting.add(item.id);
        incoming = incoming.filter((i) => i.number !== number);
      }
      if (isShut && !closed(item) && base.done) {
        pushes.push({ id: item.id, args: ['issue', 'reopen', String(number), '-R', repo], agreed: { title: item.title, done: false } });
        waiting.add(item.id);
        shut = shut.filter((n) => n !== number);
      }
    }
    Object.assign(result, mergeImported(q, repo, incoming, shut, now));
    for (const item of Object.values(q.items)) if (item.key?.startsWith(`github:${repo}#`) && !waiting.has(item.id)) item.gh = { title: item.title, done: closed(item) };
  });
  if (!send) return result;
  for (const push of pushes) {
    try {
      exec(push.args);
      store.mutate(who.session, null, (q) => { const item = q.items[push.id]; if (item) item.gh = push.agreed; });
      result.sent++;
    } catch (err) { result.failed.push(`${marker(push.id)}: ${(err as Error).message.split('\n')[0]}`); }
  }
  return result;
}

/** Tasks that exist only on this computer and have not been refused an issue. */
export function unsent(q: Queue): Item[] {
  return q.order.map((id) => q.items[id]!).filter((i) => i && i.id.startsWith('W-') && !closed(i) && !i.localOnly);
}

/** Creates the issue for a local task; the task takes the issue's number as its own. */
export function publishTask(store: WorkStore, who: Actor, repo: string, id: string, exec: Exec, now = Date.now()): string {
  const item = store.load().items[id];
  if (!item) throw new Error(`no task ${id}`);
  const url = exec(['issue', 'create', '-R', repo, '--title', safeText(item.title, 160, 'the title'), '--body', 'Added from the task list.']).trim().split('\n').at(-1)!;
  const number = /\/issues\/(\d+)\s*$/.exec(url)?.[1];
  if (!number) throw new Error(`GitHub did not answer with an issue address: ${url.slice(0, 100)}`);
  return becomeIssue(store, who, repo, id, { number: Number(number), url, title: item.title, done: false }, `${id} is now #${number}`, now);
}

/** A local task takes the issue's id, so sync, the task list and the work map all treat it as that issue from now on. */
function becomeIssue(store: WorkStore, who: Actor, repo: string, id: string, issue: { number: number; url: string; title: string; done: boolean }, text: string, now: number): string {
  const next = `gh-${issue.number}`;
  store.mutate(who.session, { kind: 'sync', item: next, text }, (q) => {
    const t = q.items[id]!;
    delete q.items[id];
    q.items[next] = { ...t, id: next, title: issue.title, source: 'github', key: `github:${repo}#${issue.number}`, ref: issue.url, gh: { title: issue.title, done: issue.done }, updatedAt: now };
    if (issue.done && t.status !== 'done' && t.status !== 'dropped') setStatus(q.items[next]!, 'done', now);
    delete q.items[next]!.localOnly;
    q.order = q.order.map((x) => (x === id ? next : x));
    for (const other of Object.values(q.items)) other.dependsOn = other.dependsOn.map((d) => (d === id ? next : d));
  });
  if (existsSync(store.itemPath(id))) renameSync(store.itemPath(id), store.itemPath(next));
  const file = tasksPath(store.dir);
  if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replaceAll(`(${id})`, `(#${issue.number})`));
  return next;
}

/**
 * Links a task that exists only here to an issue that already exists, instead of making a second one. The issue's title
 * wins, since the issue is what other people see; a task that already is an issue, or an issue already in the work map,
 * is refused rather than merged.
 */
export function linkIssue(store: WorkStore, who: Actor, repo: string, id: string, number: number, exec: Exec, now = Date.now()): { id: string; title: string; renamed: boolean } {
  const q = store.load();
  const item = q.items[id] ?? q.items[id.toUpperCase()];
  if (!item) throw new Error(`no task ${id}`);
  if (item.source === 'github') throw new Error(`${item.id} is already issue ${marker(item.id)}`);
  if (q.items[`gh-${number}`]) throw new Error(`issue #${number} is already in the work map as gh-${number}; drop ${item.id} instead if they are the same task`);
  let v: { number?: number; title?: string; url?: string; state?: string };
  try { v = JSON.parse(exec(['issue', 'view', String(number), '-R', repo, '--json', 'number,title,url,state'])) as typeof v; } catch (err) { throw new Error(`could not read issue #${number} in ${repo}: ${(err as Error).message.split('\n')[0]}`); }
  if (v.number !== number || typeof v.url !== 'string') throw new Error(`issue #${number} was not found in ${repo}`);
  const title = clean(String(v.title ?? ''), 160);
  const next = becomeIssue(store, who, repo, item.id, { number, url: v.url, title, done: v.state === 'CLOSED' }, `${item.id} linked to #${number}`, now);
  return { id: next, title, renamed: title !== item.title };
}

/** Records the pull request that does a task. The branch is filled in from it when the task has none. `null` removes it. */
export function linkPull(store: WorkStore, who: Actor, repo: string, id: string, number: number | null, exec: Exec, now = Date.now()): Item {
  let pr: { number: number; url: string; branch: string } | null = null;
  if (number !== null) {
    let v: { number?: number; url?: string; headRefName?: string };
    try { v = JSON.parse(exec(['pr', 'view', String(number), '-R', repo, '--json', 'number,url,headRefName'])) as typeof v; } catch (err) { throw new Error(`could not read pull request #${number} in ${repo}: ${(err as Error).message.split('\n')[0]}`); }
    if (v.number !== number || typeof v.url !== 'string') throw new Error(`pull request #${number} was not found in ${repo}`);
    pr = { number, url: v.url, branch: String(v.headRefName ?? '') };
  }
  return store.mutate(who.session, { kind: 'link', item: id, text: pr ? `pull request #${pr.number}` : 'no pull request' }, (q) => {
    const t = q.items[id] ?? q.items[`gh-${id.replace(/^#/, '')}`] ?? q.items[id.toUpperCase()];
    if (!t) throw new Error(`no task ${id}`);
    if (pr) {
      t.pull = { number: pr.number, url: pr.url };
      if (!t.branch && pr.branch) t.branch = pr.branch;
    } else delete t.pull;
    t.updatedAt = now;
    return t;
  });
}

// ---- lists kept somewhere else ------------------------------------------------------------------------------------

/** A file that is a task list by its name. Checklists inside other documents (a pull request template) are not. */
export const isTaskListName = (path: string): boolean => /(^|\/)(todos?|tasks|backlog|roadmap)([-_.][^/]*)?\.md$/i.test(path) && !/(^|\/)(\.github|\.claude|node_modules|templates?)\//i.test(path);

export const taskLines = (text: string): string[] => text.split(/\r?\n/).filter((l) => LINE.test(l));

export function findTaskLists(root: string, workDir: string, depth = 3): { path: string; count: number }[] {
  const out: { path: string; count: number }[] = [];
  const walk = (dir: string, level: number) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, entry.name);
      const path = relative(root, at).split('\\').join('/');
      if (entry.isDirectory()) { if (level < depth && !entry.name.startsWith('.') && entry.name !== 'node_modules' && path !== workDir) walk(at, level + 1); }
      else if (isTaskListName(path)) { const count = taskLines(readFileSync(at, 'utf8')).length; if (count) out.push({ path, count }); }
    }
  };
  walk(root, 0);
  return out;
}

/** Moves the task lines of each file into `tasks.md`, leaving everything else and a note saying where they went. */
export function moveTaskLists(root: string, workDir: string, paths: readonly string[]): number {
  const file = tasksPath(join(root, workDir));
  mkdirSync(dirname(file), { recursive: true });
  let text = existsSync(file) ? readFileSync(file, 'utf8') : HEADER;
  let moved = 0;
  for (const path of paths) {
    const source = readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
    const lines = taskLines(source);
    if (!lines.length) continue;
    // A marker from elsewhere would be read as one of ours.
    text = `${text.replace(/\n*$/, '\n')}${lines.map((l) => l.trim().replace(/\s+\((W-\d+|#\d+)\)$/, '')).join('\n')}\n`;
    writeFileSync(join(root, path), `${source.split('\n').filter((l) => !LINE.test(l)).join('\n').replace(/\n*$/, '\n')}\nTasks are kept in \`${workDir}/${TASKS_FILE}\`.\n`);
    moved += lines.length;
  }
  writeFileSync(file, text);
  return moved;
}
