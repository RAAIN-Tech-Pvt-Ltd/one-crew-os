/**
 * Where work comes from. Importing is read-only: issues are read through the `gh` CLI (the user's own login), only
 * titles, labels, milestones and links are stored, and issue bodies are mined for dependencies but never kept,
 * because an issue body is untrusted text that an agent might otherwise read as instructions.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { clean } from './model.ts';
import type { Item, Queue } from './model.ts';

export interface Imported {
  key: string;
  number: number;
  title: string;
  priority: number;
  labels: string[];
  milestone?: string;
  ref?: string;
  deps: number[];
}

export type Exec = (args: string[]) => string;

export const ghExec: Exec = (args) => execFileSync('gh', args, { windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

interface GhIssue {
  number: number;
  title: string;
  state?: string;
  url?: string;
  body?: string | null;
  labels?: { name: string }[];
  milestone?: { title?: string } | null;
}

export function priorityFromLabels(labels: string[]): number {
  for (const l of labels) {
    const m = /^(?:p|priority[:/ -]?)([0-3])$/i.exec(l.trim());
    if (m) return Number(m[1]);
    const w = /^(?:priority[:/ -]?)?(critical|urgent|high|medium|low)$/i.exec(l.trim());
    if (w) return { critical: 0, urgent: 0, high: 1, medium: 2, low: 3 }[(w[1] as string).toLowerCase() as 'critical'] ?? 2;
  }
  return 2;
}

/** Issue numbers an issue says it depends on ("Depends on #12, #14", "blocked by owner/repo#3"). */
export function dependenciesIn(body: string): number[] {
  const out = new Set<number>();
  const re = /\b(?:depends on|blocked by|requires|needs)\s+((?:[\w.-]+\/[\w.-]+)?#\d+(?:\s*(?:,|and|&)\s*(?:[\w.-]+\/[\w.-]+)?#\d+)*)/gi;
  for (const m of body.matchAll(re)) for (const n of (m[1] ?? '').matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  return [...out];
}

export function parseIssues(json: string, repo: string): Imported[] {
  const rows = JSON.parse(json) as GhIssue[];
  return rows.map((r) => {
    const labels = (r.labels ?? []).map((l) => clean(l.name, 40)).slice(0, 12);
    const url = typeof r.url === 'string' && /^https:\/\//.test(r.url) ? r.url : undefined;
    return {
      key: `github:${repo}#${r.number}`, number: r.number, title: clean(r.title, 160), priority: priorityFromLabels(labels), labels,
      ...(r.milestone?.title ? { milestone: clean(r.milestone.title, 60) } : {}), ...(url ? { ref: url } : {}),
      deps: dependenciesIn(r.body ?? '').filter((n) => n !== r.number),
    };
  });
}

export interface GithubOptions {
  repo?: string;
  labels?: string[];
  assignee?: string;
  limit?: number;
}

export function fetchGithub(cwd: string, o: GithubOptions, exec: Exec = ghExec): { repo: string; open: Imported[]; closed: number[] } {
  const repo = o.repo ?? (JSON.parse(exec(['repo', 'view', '--json', 'nameWithOwner'])) as { nameWithOwner: string }).nameWithOwner;
  const filter: string[] = [];
  for (const l of o.labels ?? []) filter.push('--label', l);
  if (o.assignee) filter.push('--assignee', o.assignee);
  const limit = String(Math.min(Math.max(o.limit ?? 200, 1), 500));
  void cwd;
  const open = parseIssues(exec(['issue', 'list', '-R', repo, '--state', 'open', '--limit', limit, '--json', 'number,title,url,body,labels,milestone', ...filter]), repo);
  const closedRows = JSON.parse(exec(['issue', 'list', '-R', repo, '--state', 'closed', '--limit', '100', '--json', 'number'])) as { number: number }[];
  return { repo, open, closed: closedRows.map((r) => r.number) };
}

export interface SyncStats {
  added: number;
  updated: number;
  closed: number;
  cycles: string[][];
}

/** Merges imported issues into the queue by stable key. Local order, status and claims are never overwritten. */
export function mergeImported(q: Queue, repo: string, open: Imported[], closed: number[], now: number): SyncStats {
  const stats: SyncStats = { added: 0, updated: 0, closed: 0, cycles: [] };
  const idOf = (n: number) => `gh-${n}`;
  const sorted = [...open].sort((a, b) => a.priority - b.priority || (a.milestone ?? '~').localeCompare(b.milestone ?? '~') || a.number - b.number);
  for (const imp of sorted) {
    const id = idOf(imp.number);
    const existing = q.items[id];
    const dependsOn = imp.deps.map(idOf).filter((d) => d !== id);
    if (existing) {
      const changed = existing.title !== imp.title || existing.priority !== imp.priority || existing.milestone !== imp.milestone || JSON.stringify(existing.dependsOn) !== JSON.stringify(dependsOn);
      existing.title = imp.title; existing.priority = imp.priority; existing.labels = imp.labels; existing.dependsOn = dependsOn;
      if (imp.milestone) existing.milestone = imp.milestone; else delete existing.milestone;
      if (imp.ref) existing.ref = imp.ref;
      if (existing.status === 'done' || existing.status === 'dropped') { existing.status = 'todo'; delete existing.doneAt; }
      if (changed) { existing.updatedAt = now; stats.updated++; }
      continue;
    }
    const item: Item = {
      id, title: imp.title, status: 'todo', priority: imp.priority, source: 'github', key: imp.key, dependsOn, labels: imp.labels,
      ...(imp.milestone ? { milestone: imp.milestone } : {}), ...(imp.ref ? { ref: imp.ref } : {}), createdAt: now, updatedAt: now,
    };
    q.items[id] = item;
    q.order.push(id);
    stats.added++;
  }
  const closedSet = new Set(closed.map(idOf));
  for (const item of Object.values(q.items)) {
    if (item.source !== 'github' || !item.key?.startsWith(`github:${repo}#`)) continue;
    if (closedSet.has(item.id) && item.status !== 'done' && item.status !== 'dropped') {
      item.status = 'done'; item.doneAt = now; item.updatedAt = now; delete item.claim; stats.closed++;
    }
  }
  q.sync = { source: 'github', repo, at: now, ...(q.sync?.labels ? { labels: q.sync.labels } : {}), ...(q.sync?.assignee ? { assignee: q.sync.assignee } : {}) };
  return stats;
}

/** `- [ ] text` / `- [x] text` lines of a markdown file, as manual items keyed by file and text. */
export function parseChecklist(md: string, file: string): { key: string; title: string; done: boolean }[] {
  const out: { key: string; title: string; done: boolean }[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s{0,3}[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (!m) continue;
    const title = clean((m[2] ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), 160);
    if (!title) continue;
    out.push({ key: `md:${file}:${createHash('sha1').update(title.toLowerCase()).digest('hex').slice(0, 8)}`, title, done: m[1] !== ' ' });
  }
  return out;
}
