/**
 * The existing-asset migration pipeline (issue 176, spec section 14): inventory the company's GitHub documents and open
 * issues, classify each, find duplicates and conflicts, mark decisions that have no approval evidence as
 * `historical_unverified`, propose an action, and write ASSET_INVENTORY.md and MIGRATION_REPORT.md. Publishing copies a
 * record into the canonical location the storage plan chose and links it back to its source.
 *
 * Originals are never changed. The GitHub seam can only GET, and publishing writes new files only (it refuses to
 * overwrite). Nothing here deletes, moves or archives a source; duplicates and conflicts are reported, never merged.
 * The company Drive's part is in drive-assets.ts.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { readPlan, PROVIDERS, type Provider } from '../storage/plan.ts';
import { inventory as repoInventory, links as repoLinks } from './repos.ts';
import { companyRecord } from './home.ts';

export type Kind = 'decision-approved' | 'decision-proposed' | 'requirement' | 'task' | 'policy' | 'meeting-note' | 'research' | 'project-doc' | 'historical' | 'obsolete';
export type Access = 'public' | 'private' | 'unknown';

export interface Asset {
  platform: 'github' | 'drive';
  /** Stable: `github:<owner/repo>:<path>` for a document, `github:<owner/repo>#<n>` for an issue, `drive:<file id>` in Drive. */
  id: string;
  name: string;
  /** Where a person opens it. */
  location: string;
  /** The version read, so a later change to the original is noticed (a blob sha or an updated time). */
  version: string;
  owner?: string;
  modified?: string;
  access: Access;
  department?: string;
  initiative?: string;
  /** Text as read, capped; untrusted, used only to classify and to publish a copy. */
  text: string;
}

/** Only reads. A seam without a write method is how "no code path changes an original" is kept. */
export interface AssetApi { get(path: string): unknown }

export interface Inventory { version: 1; at: string; assets: Asset[]; inspected: string[]; inaccessible: { source: string; why: string }[] }

const TEXT_CAP = 200_000;
const FILES_CAP = 500;
const DOC = /\.(md|mdx|markdown|txt|rst|adoc)$/i;

function pages<T>(api: AssetApi, path: string): T[] {
  const out: T[] = [];
  for (let page = 1; page <= 10; page++) {
    const got = api.get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`) as T[];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

const decode = (b64: string): string => Buffer.from(b64.replace(/\n/g, ''), 'base64').toString('utf8');

/** One repository's documents on its default branch and its open issues. */
export function readRepo(repo: string, api: AssetApi, department?: string): Asset[] {
  const meta = api.get(`repos/${repo}`) as { default_branch: string; private: boolean; owner?: { login: string }; archived?: boolean };
  const access: Access = meta.private ? 'private' : 'public';
  const branch = meta.default_branch;
  const tree = api.get(`repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`) as { tree: { path: string; type: string; sha: string; size?: number }[] };
  const out: Asset[] = [];
  for (const f of tree.tree.filter((t) => t.type === 'blob' && DOC.test(t.path) && !t.path.startsWith('node_modules/')).slice(0, FILES_CAP)) {
    const blob = api.get(`repos/${repo}/git/blobs/${f.sha}`) as { content: string; encoding: string };
    const text = (blob.encoding === 'base64' ? decode(blob.content) : blob.content).slice(0, TEXT_CAP);
    const last = (api.get(`repos/${repo}/commits?path=${encodeURIComponent(f.path)}&sha=${encodeURIComponent(branch)}&per_page=1`) as { commit?: { author?: { date?: string; name?: string } }; author?: { login?: string } }[])[0];
    out.push({
      platform: 'github', id: `github:${repo}:${f.path}`, name: f.path, location: `https://github.com/${repo}/blob/${branch}/${f.path}`, version: f.sha,
      ...(last?.author?.login ? { owner: last.author.login } : last?.commit?.author?.name ? { owner: last.commit.author.name } : {}),
      ...(last?.commit?.author?.date ? { modified: last.commit.author.date } : {}),
      access, ...(department ? { department } : {}), text,
    });
  }
  for (const i of pages<{ number: number; title: string; body?: string | null; html_url: string; updated_at: string; user?: { login: string }; assignee?: { login: string } | null; milestone?: { title: string } | null; pull_request?: unknown }>(api, `repos/${repo}/issues?state=open`)) {
    if (i.pull_request) continue;
    out.push({
      platform: 'github', id: `github:${repo}#${i.number}`, name: i.title, location: i.html_url, version: i.updated_at,
      ...(i.assignee?.login ? { owner: i.assignee.login } : i.user?.login ? { owner: i.user.login } : {}),
      modified: i.updated_at, access, ...(department ? { department } : {}), ...(i.milestone?.title ? { initiative: i.milestone.title } : {}),
      text: `${i.title}\n\n${i.body ?? ''}`.slice(0, TEXT_CAP),
    });
  }
  return out;
}

/** Reads every named repository, or the live ones in the repository inventory. A repository that fails is listed as inaccessible. */
export function takeInventory(root: string, api: AssetApi, repos?: string[], now = new Date()): Inventory {
  const linked = repoLinks(root);
  const known = repoInventory(root);
  const list = repos?.length ? repos : known.filter((r) => !r.archived).map((r) => r.fullName);
  const dept = (repo: string): string | undefined => {
    const id = known.find((r) => r.fullName === repo)?.id;
    return linked.find((l) => l.repoId === id && l.unit.startsWith('department:'))?.unit.slice('department:'.length);
  };
  const inv: Inventory = { version: 1, at: now.toISOString(), assets: [], inspected: [], inaccessible: [] };
  for (const repo of list) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) { inv.inaccessible.push({ source: repo, why: 'not an owner/name repository' }); continue; }
    try { inv.assets.push(...readRepo(repo, api, dept(repo))); inv.inspected.push(`GitHub ${repo}`); }
    catch (e) { inv.inaccessible.push({ source: `GitHub ${repo}`, why: (e as Error).message.slice(0, 200) }); }
  }
  return inv;
}

const lower = (s: string): string => s.toLowerCase();
const head = (a: Asset): string => lower(`${a.name}\n${a.text.slice(0, 1500)}`);

/** What an asset is, with the reason shown beside it. */
export function classify(a: Asset, now = new Date()): { kind: Kind; because: string } {
  const h = head(a); const path = lower(a.name);
  if (/(^|\/)(archive|archived|obsolete|deprecated)\//.test(path) || /\b(deprecated|obsolete|no longer (used|valid|applies)|superseded by)\b/.test(h)) return { kind: 'obsolete', because: 'it says it is deprecated, obsolete or superseded, or sits in an archive folder' };
  if (a.id.includes('#')) return { kind: 'task', because: 'it is an open issue' };
  if (/(^|\/)(adr|adrs|decisions?)\//.test(path) || /^#\s*(adr\b|decision\b)/m.test(h) || /^##\s*decision\s*$/m.test(h)) {
    return /\bstatus:?\s*\**\s*(accepted|approved)\b/.test(h) ? { kind: 'decision-approved', because: 'a decision record whose status says accepted' } : { kind: 'decision-proposed', because: 'a decision record whose status is not accepted' };
  }
  if (/polic(y|ies)/.test(path) || /^#\s*.*\bpolicy\b/m.test(h)) return { kind: 'policy', because: 'its name or title says policy' };
  if (/(meeting|minutes|standup|retro)/.test(path) || /\b(attendees|action items)\b/.test(h)) return { kind: 'meeting-note', because: 'its name or text reads as meeting notes' };
  if (/(research|spike|investigation|survey|comparison)/.test(path) || /^#\s*.*\b(research|spike|investigation)\b/m.test(h)) return { kind: 'research', because: 'its name or title says research' };
  if (/(requirement|spec|prd)/.test(path) || /\bacceptance criteria\b/.test(h) || (a.text.match(/\b(must|shall)\b/gi)?.length ?? 0) >= 3) return { kind: 'requirement', because: 'it states requirements (a spec, acceptance criteria or must/shall lines)' };
  if (a.modified && now.getTime() - Date.parse(a.modified) > 365 * 864e5) return { kind: 'historical', because: 'unchanged for more than a year' };
  return { kind: 'project-doc', because: 'project documentation by default' };
}

export type FindingType = 'duplicate-document' | 'duplicate-task' | 'contradictory-decisions' | 'superseded-requirement' | 'stale-plan';
export interface Finding { type: FindingType; ids: string[]; note: string }

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const hash = (s: string): string => createHash('sha256').update(norm(s)).digest('hex');
const title = (a: Asset): string => {
  const t = a.text.match(/^#\s+(.+)$/m)?.[1] ?? a.name.replace(/^.*\//, '').replace(/\.[a-z]+$/i, '');
  return norm(t.replace(/^(adr|decision)[\s-]*\d*[:.\s-]*/i, '').replace(/^\d+[\s._-]+/, '').replace(/[-_]+/g, ' '));
};

/** Duplicates, conflicts, superseded requirements and stale plans. Each is a finding for a person; nothing is merged. */
export function findIssues(assets: Asset[], kinds: Map<string, Kind>, now = new Date()): Finding[] {
  const out: Finding[] = [];
  const group = <K>(items: Asset[], key: (a: Asset) => K): Asset[][] => { const m = new Map<K, Asset[]>(); for (const a of items) { const k = key(a); m.set(k, [...(m.get(k) ?? []), a]); } return [...m.values()].filter((g) => g.length > 1); };
  const docs = assets.filter((a) => !a.id.includes('#') && norm(a.text).length > 0);
  for (const g of group(docs, (a) => hash(a.text))) out.push({ type: 'duplicate-document', ids: g.map((a) => a.id), note: 'the same text in more than one place' });
  for (const g of group(assets.filter((a) => a.id.includes('#')), (a) => norm(a.name))) out.push({ type: 'duplicate-task', ids: g.map((a) => a.id), note: 'open issues with the same title' });
  const decisions = assets.filter((a) => kinds.get(a.id)?.startsWith('decision'));
  for (const g of group(decisions, title)) if (new Set(g.map((a) => hash(a.text))).size > 1) out.push({ type: 'contradictory-decisions', ids: g.map((a) => a.id), note: `decisions about "${title(g[0]!)}" that say different things` });
  const reqs = assets.filter((a) => kinds.get(a.id) === 'requirement');
  for (const g of group(reqs, title)) if (new Set(g.map((a) => hash(a.text))).size > 1) out.push({ type: 'superseded-requirement', ids: g.map((a) => a.id), note: `requirements titled "${title(g[0]!)}" in more than one version; one may supersede the other` });
  for (const a of reqs) if (/\bsupersedes\b/i.test(a.text)) out.push({ type: 'superseded-requirement', ids: [a.id], note: 'it says it supersedes an earlier requirement; the earlier one may still be in use' });
  for (const a of assets) if (!a.id.includes('#') && /(plan|roadmap)/i.test(a.name) && a.modified && now.getTime() - Date.parse(a.modified) > 180 * 864e5) out.push({ type: 'stale-plan', ids: [a.id], note: 'a plan or roadmap unchanged for more than six months' });
  return out;
}

/** A decision is unverified unless its text names who approved it. Migrated history never claims an approval it cannot show. */
export const approvalEvidence = (text: string): boolean => /^\s*[-*]?\s*\**(approved by|decided by|deciders?)\**:?\**\s*\S/im.test(text);

/** The storage category a classified record belongs in. Tasks stay where they are. */
const CATEGORY: Partial<Record<Kind, string>> = { 'decision-approved': 'decisions', 'decision-proposed': 'decisions', policy: 'policies', requirement: 'projects', 'project-doc': 'projects', 'meeting-note': 'knowledge', research: 'knowledge' };

export interface Entry {
  asset: Omit<Asset, 'text'>;
  kind: Kind;
  because: string;
  verification?: 'historical_unverified' | 'approval evidence in the text';
  category?: string;
  provider?: Provider;
  action: string;
  publishable: boolean;
  status: string;
}

/** The file name a copy gets: the source's own path, or for a Drive file its name and enough of its id to be the only one. */
export const fileNameOf = (a: Asset): string => {
  const base = a.platform === 'drive' ? `${slug(a.name)}-${slug(a.id).slice(-6)}` : slug(a.id);
  return /\.(md|mdx|markdown)$/i.test(base) ? base : `${base}.md`;
};

interface Links { version: 1; records: Record<string, { to: string; sourceVersion: string; at: string; decision?: string }> }
const linksFile = (root: string): string => companyRecord(root, 'migration-links.json');
export const migrationLinks = (root: string): Links => readRecord<Links>(linksFile(root), { version: 1, records: {} });
export const inventoryFile = (root: string): string => companyRecord(root, 'asset-inventory.json');
export const readInventory = (root: string): Inventory | undefined => readRecord<Inventory | null>(inventoryFile(root), null) ?? undefined;
export const saveInventory = (root: string, inv: Inventory): void => writeJsonAtomic(inventoryFile(root), inv);

/** Classification, findings and the proposed action for every asset. */
export function assess(root: string, inv: Inventory, now = new Date()): { entries: Entry[]; findings: Finding[] } {
  const kinds = new Map<string, Kind>(); const why = new Map<string, string>();
  for (const a of inv.assets) { const c = classify(a, now); kinds.set(a.id, c.kind); why.set(a.id, c.because); }
  const findings = findIssues(inv.assets, kinds, now);
  const flagged = new Map<string, Finding>();
  for (const f of findings) for (const id of f.ids) if (!flagged.has(id)) flagged.set(id, f);
  const plan = readPlan(root); const done = migrationLinks(root).records;
  const entries = inv.assets.map((a): Entry => {
    const { text, ...asset } = a;
    const kind = kinds.get(a.id)!;
    const verification = kind.startsWith('decision') ? (approvalEvidence(text) ? 'approval evidence in the text' as const : 'historical_unverified' as const) : undefined;
    const category = CATEGORY[kind];
    const provider = category ? plan?.choices[category] : undefined;
    const rec = done[a.id];
    const status = rec ? (rec.sourceVersion === a.version ? `migrated to ${rec.to}` : `migrated to ${rec.to}; the original changed since`) : 'not migrated';
    const f = flagged.get(a.id);
    let action: string; let publishable = false;
    if (f) action = `review: ${f.type.replace(/-/g, ' ')} (${f.note})`;
    else if (kind === 'obsolete') action = 'keep in place: obsolete, not migrated';
    else if (kind === 'historical') action = 'keep in place: historical, not migrated';
    else if (kind === 'task') action = 'link only: already tracked as an issue';
    else if (!plan) action = 'choose a storage plan first (onecrew storage plan)';
    else if (a.platform === 'drive' && provider === 'drive') action = 'keep in place: already in Google Drive, where the plan keeps it';
    else if (!norm(text)) action = 'link only: its text cannot be read';
    else { action = `publish to ${category} (${PROVIDERS[provider!].label})${verification === 'historical_unverified' ? ' as historical_unverified, for a person to approve' : ''}`; publishable = true; }
    return { asset, kind, because: why.get(a.id)!, ...(verification ? { verification } : {}), ...(category ? { category } : {}), ...(provider ? { provider } : {}), action, publishable, status };
  });
  return { entries, findings };
}

const cell = (s: string | undefined): string => (s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim() || '-';

export function renderInventory(inv: Inventory, entries: Entry[]): string {
  const rows = entries.map((e) => `| ${cell(e.asset.platform)} | ${cell(e.asset.name)} | ${cell(e.asset.id)} | ${cell(e.asset.location)} | ${cell(e.asset.owner)} | ${cell(e.asset.modified?.slice(0, 10))} | ${cell(e.asset.access)} | ${cell(e.asset.department)} | ${cell(e.asset.initiative)} | ${cell(e.kind)}${e.verification === 'historical_unverified' ? ' (historical_unverified)' : ''} | ${cell(e.action)} | ${cell(e.status)} |`);
  return [
    '# Asset inventory', '',
    `Read ${inv.at.slice(0, 10)}. Every asset found, with where it lives, what it was classified as and the proposed action. Originals are not changed.`, '',
    '| Source | Name | Stable identifier | Location | Owner | Last modified | Access | Department | Initiative | Classification | Proposed action | Migration status |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows, '',
  ].join('\n');
}

export function renderReport(inv: Inventory, entries: Entry[], findings: Finding[], failed: { id: string; why: string }[] = []): string {
  const count = (p: (e: Entry) => boolean): number => entries.filter(p).length;
  const byKind = [...new Set(entries.map((e) => e.kind))].sort().map((k) => `- ${k}: ${count((e) => e.kind === k)}`);
  const list = (xs: string[]): string[] => (xs.length ? xs : ['- none']);
  return [
    '# Migration report', '',
    `Inventory read ${inv.at.slice(0, 10)}. No original was deleted, moved or changed.`, '',
    '## Sources inspected', ...list(inv.inspected.map((s) => `- ${s}`)), '',
    '## Assets found', `${entries.length} assets.`, '',
    '## Assets classified', ...list(byKind), '',
    '## Assets migrated', `${count((e) => e.status.startsWith('migrated'))} migrated; ${count((e) => e.publishable && !e.status.startsWith('migrated'))} ready to publish.`, '',
    '## Duplicates found', ...list(findings.filter((f) => f.type.startsWith('duplicate')).map((f) => `- ${f.note}: ${f.ids.join(', ')}`)), '',
    '## Conflicts found', ...list(findings.filter((f) => !f.type.startsWith('duplicate')).map((f) => `- ${f.note}: ${f.ids.join(', ')}`)), '',
    '## Records requiring human validation', ...list(entries.filter((e) => e.verification === 'historical_unverified').map((e) => `- ${e.asset.id}: a decision with no approval evidence, recorded as historical_unverified`)), '',
    '## Inaccessible sources', ...list(inv.inaccessible.map((i) => `- ${i.source}: ${i.why}`)), '',
    '## Failed migrations', ...list(failed.map((f) => `- ${f.id}: ${f.why}`)), '',
    '## Remaining work', ...list([
      ...(entries.some((e) => e.action.startsWith('review')) ? [`- ${count((e) => e.action.startsWith('review'))} assets wait on a person to settle a duplicate or conflict`] : []),
      ...(entries.some((e) => e.action.startsWith('choose a storage plan')) ? ['- choose a storage plan, then publish'] : []),
      ...(count((e) => e.publishable && !e.status.startsWith('migrated')) ? [`- ${count((e) => e.publishable && !e.status.startsWith('migrated'))} assets ready to publish`] : []),
      ...(entries.some((e) => e.status.includes('changed since')) ? ['- some originals changed after they were migrated; compare and publish again by hand'] : []),
    ]), '',
  ].join('\n');
}

/** Writes ASSET_INVENTORY.md and MIGRATION_REPORT.md into `dir`. These are reports, so they are replaced on each run. */
export function writeReports(dir: string, inv: Inventory, entries: Entry[], findings: Finding[], failed: { id: string; why: string }[] = []): string[] {
  mkdirSync(dir, { recursive: true });
  const a = join(dir, 'ASSET_INVENTORY.md'); const b = join(dir, 'MIGRATION_REPORT.md');
  writeFileSync(a, renderInventory(inv, entries)); writeFileSync(b, renderReport(inv, entries, findings, failed));
  return [a, b];
}

const slug = (id: string): string => id.replace(/^(github|drive):/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 150);

export function recordText(a: Asset, e: Entry, at: string): string {
  return [
    '---',
    `source: ${a.location}`,
    `source_id: ${a.id}`,
    `source_version: ${a.version}`,
    `classification: ${e.kind}`,
    ...(e.verification ? [`status: ${e.verification === 'historical_unverified' ? 'historical_unverified' : 'approval evidence in the original; confirm before relying on it'}`] : []),
    `migrated: ${at}`,
    '---', '',
    a.text, '',
  ].join('\n');
}

/** Records where a source's copy is, and its decision in the register when one is asked for. */
export function link(root: string, a: Asset, to: string, now: Date, decide?: (title: string, source: string) => string): void {
  const links = migrationLinks(root);
  const decision = decide?.(title(a) || a.name, a.location);
  links.records[a.id] = { to, sourceVersion: a.version, at: now.toISOString(), ...(decision ? { decision } : {}) };
  writeJsonAtomic(linksFile(root), links);
}

export interface PublishResult { written: string[]; skipped: { id: string; why: string }[]; failed: { id: string; why: string }[] }

/**
 * Writes each publishable record as a new file under `into/<category>/`, a checkout of the canonical location the
 * storage plan chose, and links it to its source. An existing file is never overwritten; the person commits and pushes.
 * `decide` records each decision in the company's decision register as historical_unverified.
 */
export function publish(root: string, inv: Inventory, into: string, o: { now?: Date; decide?: (title: string, source: string) => string } = {}): PublishResult {
  const now = o.now ?? new Date(); const at = now.toISOString();
  const { entries } = assess(root, inv, now);
  const r: PublishResult = { written: [], skipped: [], failed: [] };
  for (const e of entries) {
    if (!e.publishable || e.provider === 'drive') continue;
    const had = migrationLinks(root).records[e.asset.id];
    if (had) { r.skipped.push({ id: e.asset.id, why: `already migrated to ${had.to}` }); continue; }
    const a = inv.assets.find((x) => x.id === e.asset.id)!;
    const path = join(into, e.category!, fileNameOf(a));
    if (existsSync(path)) { r.skipped.push({ id: a.id, why: `${path} already exists; nothing was overwritten` }); continue; }
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, recordText(a, e, at), { flag: 'wx' });
      link(root, a, path, now, e.kind.startsWith('decision') ? o.decide : undefined);
      r.written.push(path);
    } catch (err) { r.failed.push({ id: a.id, why: (err as Error).message.slice(0, 200) }); }
  }
  return r;
}
