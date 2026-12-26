/**
 * A word index over one repository, so an agent or a person finds the few passages that answer a question instead of
 * reading the repository again. It is a cache: one SQLite file per repository under the data
 * home, never in the repository, rebuilt from the files git tracks. Each passage carries its path, first line, the
 * commit that last changed the file and that commit's date. Embeddings are not part of this version.
 *
 * Prose is cut at its headings and code at its top-level declarations. Text that matches a secret pattern is replaced
 * by `[withheld]` before it is stored, and the paths in `.onecrew/search.json` (`{ "exclude": ["folder/", ...] }`) are
 * left out when the index is built, so they cannot be found at all.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { dataHome, workspaceId } from '../paths.ts';
import { SECRET_PATTERNS } from '../secret-patterns.ts';

/** Bumped when the stored shape or the way text is cut changes, so an old index is rebuilt instead of misread. */
const SCHEMA = '1';
const PROSE = new Set(['.md', '.mdx', '.txt']);
const CODE = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '.py', '.go', '.rs', '.java', '.cs', '.rb', '.php', '.sh', '.ps1']);
/** Folders that hold built or copied output, never the source of an answer. */
const GENERATED = /(^|\/)(node_modules|dist|build|out|coverage|vendor|\.next|\.turbo|\.cache|target)\//;
const MAX_FILE = 256 * 1024;
const MAX_CHUNK = 2400;

export interface Chunk { path: string; line: number; title: string; body: string; kind: 'prose' | 'code' }
export interface Hit {
  path: string; line: number; title: string; snippet: string; commit: string; date: string; kind: 'prose' | 'code';
  /** BM25 score from SQLite, less for a test or a dated record: lower is a better match. Lets hits from two repositories' indexes be ranked together. */
  score: number;
}
export interface IndexInfo { file: string; commit?: string; builtAt?: string; files: number; passages: number }
export interface Staleness extends IndexInfo { exists: boolean; head?: string; changed: string[]; added: string[]; removed: string[]; schemaChanged: boolean }
export interface BuildResult extends IndexInfo { indexed: number; removed: number; withheld: number; ms: number }

export const indexFile = (root: string, home: string = dataHome()): string => join(home, 'index', `${workspaceId(root)}.db`);

const git = (root: string, args: string[]): string => execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const hash = (text: string | Buffer): string => createHash('sha1').update(text).digest('hex');

function excluded(root: string): string[] {
  const file = join(root, '.onecrew', 'search.json');
  if (!existsSync(file)) return [];
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as { exclude?: unknown };
    return Array.isArray(v.exclude) ? v.exclude.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.replace(/\\/g, '/').replace(/^\.\//, '')) : [];
  } catch { return []; }
}

/**
 * The files the index reads: tracked ones and new ones git does not ignore, sorted, with the paths a person excluded
 * and generated output left out.
 */
export function sources(root: string): string[] {
  const skip = excluded(root);
  return [...new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))]
    .filter((p) => PROSE.has(extname(p).toLowerCase()) || CODE.has(extname(p).toLowerCase()))
    .filter((p) => !GENERATED.test(p) && !/\.min\.js$/.test(p) && !/(^|\/)package-lock\.json$/.test(p))
    .filter((p) => !skip.some((s) => p === s || p.startsWith(s.endsWith('/') ? s : `${s}/`)))
    .sort();
}

/** Splits a camelCase or snake_case word into its parts, so "discover services" finds `discoverServices`. */
export function wordsOf(text: string): string {
  const out = new Set<string>();
  for (const w of text.match(/[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*/g) ?? []) {
    const parts = w.split(/[_-]/).flatMap((p) => p.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' '));
    if (parts.length > 1) for (const p of parts) if (p.length > 1) out.add(p.toLowerCase());
  }
  return [...out].join(' ');
}

const DECL = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|abstract\s+class)\s+([A-Za-z_$][\w$]*)|^test\(\s*['"`](.+?)['"`]|^(?:def|class)\s+([A-Za-z_]\w*)|^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/;

/** Cuts one file into passages: prose at headings, code at top-level declarations, each kept under a size cap. */
export function chunk(path: string, text: string): Chunk[] {
  const lines = text.split(/\r?\n/);
  const prose = PROSE.has(extname(path).toLowerCase());
  const starts: { line: number; title: string }[] = [{ line: 0, title: '' }];
  const trail: string[] = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (prose) {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      const h = !fence && /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(l);
      if (h) {
        trail.length = h[1]!.length - 1;
        trail[h[1]!.length - 1] = h[2]!;
        starts.push({ line: i, title: trail.filter(Boolean).join(' > ') });
      }
    } else {
      const m = DECL.exec(l);
      if (m) {
        // A comment block right above a declaration belongs to it.
        let at = i;
        while (at > 0 && /^\s*(\/\*\*|\*|\/\/|#(?!!))/.test(lines[at - 1]!) && at > (starts[starts.length - 1]!.line)) at--;
        starts.push({ line: at, title: m[1] ?? m[2] ?? m[3] ?? m[4] ?? '' });
      }
    }
  }
  const out: Chunk[] = [];
  const file = path.split('/').pop()!;
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s]!.line;
    const to = s + 1 < starts.length ? starts[s + 1]!.line : lines.length;
    if (to <= from) continue;
    let piece: string[] = [];
    let pieceStart = from;
    const flush = () => {
      const body = piece.join('\n').trim();
      if (body) out.push({ path, line: pieceStart + 1, title: starts[s]!.title || file, body, kind: prose ? 'prose' : 'code' });
      piece = [];
    };
    for (let i = from; i < to; i++) {
      if (piece.join('\n').length + lines[i]!.length > MAX_CHUNK && piece.length) { flush(); pieceStart = i; }
      piece.push(lines[i]!);
    }
    flush();
  }
  return out;
}

/** The passage with every text that looks like a secret replaced, and how many were replaced. */
export function withhold(body: string): { text: string; count: number } {
  let count = 0;
  let text = body;
  for (const [re] of SECRET_PATTERNS) text = text.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), () => { count++; return '[withheld]'; });
  return { text, count };
}

/**
 * Node's SQLite is loaded on first use, not when the command line starts: on Node versions that still call it
 * experimental, loading it prints a warning, and only search and index need it.
 */
const sqlite = (): typeof import('node:sqlite') => createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

function open(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true });
  const db = new (sqlite().DatabaseSync)(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, commit_id TEXT NOT NULL, date TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(path, title, body, words, line UNINDEXED, kind UNINDEXED, tokenize = 'porter unicode61');`);
  return db;
}

const meta = (db: DatabaseSync, key: string): string | undefined => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const setMeta = (db: DatabaseSync, key: string, value: string): void => { db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value); };

/** The commit that last changed each path, and its date, from one pass over the history. */
function lastChanges(root: string): Map<string, { commit: string; date: string }> {
  const out = new Map<string, { commit: string; date: string }>();
  let cur: { commit: string; date: string } | undefined;
  let log = '';
  try { log = git(root, ['-c', 'core.quotepath=false', 'log', '--format=%x00%H %cI', '--name-only', '--no-renames']); } catch { return out; }
  for (const line of log.split('\n')) {
    if (line.startsWith('\0')) { const [c, d] = line.slice(1).split(' '); cur = { commit: c!, date: d! }; continue; }
    if (cur && line && !out.has(line)) out.set(line, cur);
  }
  return out;
}

function current(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of sources(root)) {
    const full = join(root, p);
    try { if (statSync(full).size <= MAX_FILE) out.set(p, hash(readFileSync(full))); } catch { /* deleted from the working tree */ }
  }
  return out;
}

const head = (root: string): string | undefined => { try { return git(root, ['rev-parse', 'HEAD']).trim(); } catch { return undefined; } };

function info(db: DatabaseSync, file: string): IndexInfo {
  const files = Number((db.prepare('SELECT count(*) n FROM files').get() as { n: number }).n);
  const passages = Number((db.prepare('SELECT count(*) n FROM passages').get() as { n: number }).n);
  return { file, commit: meta(db, 'commit'), builtAt: meta(db, 'builtAt'), files, passages };
}

/** What changed since the index was built: files edited, added or deleted, and a schema that no longer matches. */
export function status(root: string, home?: string): Staleness {
  const file = indexFile(root, home);
  const now = current(root);
  if (!existsSync(file)) return { file, exists: false, files: 0, passages: 0, head: head(root), changed: [], added: [...now.keys()], removed: [], schemaChanged: false };
  const db = open(file);
  try {
    const stored = new Map((db.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[]).map((r) => [r.path, r.hash]));
    const changed: string[] = [];
    const added: string[] = [];
    for (const [p, h] of now) { const was = stored.get(p); if (was === undefined) added.push(p); else if (was !== h) changed.push(p); }
    const removed = [...stored.keys()].filter((p) => !now.has(p)).sort();
    return { ...info(db, file), exists: true, head: head(root), changed, added, removed, schemaChanged: meta(db, 'schema') !== SCHEMA };
  } finally { db.close(); }
}

/** Brings the index up to date: only the files whose content changed are read again; `full` starts from nothing. */
export function build(root: string, o: { home?: string; full?: boolean } = {}): BuildResult {
  const t0 = performance.now();
  const file = indexFile(root, o.home);
  let db = open(file);
  if (o.full || meta(db, 'schema') !== SCHEMA) {
    db.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
    db = open(file);
  }
  try {
    const now = current(root);
    const stored = new Map((db.prepare('SELECT path, hash FROM files').all() as { path: string; hash: string }[]).map((r) => [r.path, r.hash]));
    const stale = [...now].filter(([p, h]) => stored.get(p) !== h).map(([p]) => p);
    const gone = [...stored.keys()].filter((p) => !now.has(p));
    const history = stale.length ? lastChanges(root) : new Map();
    const commit = head(root) ?? '';
    let withheldCount = 0;
    db.exec('BEGIN');
    try {
      const dropFile = db.prepare('DELETE FROM files WHERE path = ?');
      const dropText = db.prepare('DELETE FROM passages WHERE path = ?');
      const addFile = db.prepare('INSERT INTO files (path, hash, commit_id, date) VALUES (?, ?, ?, ?)');
      const addText = db.prepare('INSERT INTO passages (path, title, body, words, line, kind) VALUES (?, ?, ?, ?, ?, ?)');
      for (const p of [...gone, ...stale]) { dropFile.run(p); dropText.run(p); }
      for (const p of stale) {
        const text = readFileSync(join(root, p), 'utf8');
        const last = history.get(p) ?? { commit: 'uncommitted', date: '' };
        addFile.run(p, now.get(p)!, last.commit, last.date);
        for (const c of chunk(p, text)) {
          const safe = withhold(c.body);
          withheldCount += safe.count;
          addText.run(c.path, c.title, safe.text, wordsOf(`${c.path} ${c.title} ${safe.text}`), c.line, c.kind);
        }
      }
      setMeta(db, 'schema', SCHEMA);
      setMeta(db, 'commit', commit);
      setMeta(db, 'builtAt', new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { ...info(db, file), indexed: stale.length, removed: gone.length, withheld: withheldCount, ms: Math.round(performance.now() - t0) };
  } finally { db.close(); }
}

const STOP = new Set('a an and are as at be by can do does for from how i in is it of on or should so that the this to was we what when where which who why will with without you your'.split(' '));

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.[a-z]+$/i;
const DATED_RECORD = /(^|\/)\d{4}-\d{2}-\d{2}-[^/]*$/;

/**
 * How much a file's own score counts. A test repeats the words of what it tests, and a dated record tells how something
 * came to be; the code or the page that holds the answer now comes first when they match about as well. A question that
 * asks for a test, or for what changed, gets them at full weight.
 */
const standing = (path: string, question: string): number => {
  if (TEST_FILE.test(path)) return /\btest(s|ed|ing)?\b/i.test(question) ? 1 : 0.7;
  if (DATED_RECORD.test(path)) return /^when\b|\b(chang(e|es|ed)|record|history)\b/i.test(question) ? 1 : 0.7;
  return 1;
};

/** The words of a question as an FTS5 query: each word quoted, any of them may match, ranked by how well they all do. */
export function query(question: string): string {
  const words = (question.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}_.-]*/gu) ?? []).flatMap((w) => [w.toLowerCase(), ...wordsOf(w).split(' ').filter(Boolean)]);
  const keep = [...new Set(words.map((w) => w.replace(/^[._-]+|[._-]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)))];
  return keep.map((w) => `"${w.replace(/"/g, '""')}"`).join(' OR ');
}

/** The passages that best answer a question, best first and one per file. The index is read as it is; call `build` to refresh it. */
export function search(root: string, question: string, o: { home?: string; limit?: number; /** Files the person who asks may read; the others are left out before the best are chosen. */ may?: (path: string) => boolean } = {}): Hit[] {
  const file = indexFile(root, o.home);
  if (!existsSync(file)) return [];
  const q = query(question);
  if (!q) return [];
  const db = open(file);
  try {
    // Weights: path 3, title 5, body 1, split identifier words 2. Ties keep a stable order, so a rebuild ranks the same.
    const rows = db.prepare(`SELECT p.path, p.title, p.line, p.kind, f.commit_id, f.date,
        snippet(passages, 2, '[', ']', ' ... ', 16) AS snip, bm25(passages, 3.0, 5.0, 1.0, 2.0) AS score
      FROM passages p JOIN files f ON f.path = p.path WHERE passages MATCH ? ORDER BY score, p.path, p.line LIMIT ?`)
      .all(q, o.may ? 5_000 : 200) as { path: string; title: string; line: number; kind: 'prose' | 'code'; commit_id: string; date: string; snip: string; score: number }[];
    // The sort is stable, so equal scores keep the order above.
    if (o.may) { const may = o.may; rows.splice(0, rows.length, ...rows.filter((r) => may(r.path))); }
    for (const r of rows) r.score = Number(r.score) * standing(r.path, question);
    rows.sort((a, b) => a.score - b.score);
    const seen = new Set<string>();
    const best = rows.filter((r) => !seen.has(r.path) && seen.add(r.path)).slice(0, Math.max(1, Math.min(50, o.limit ?? 5)));
    return best.map((r) => ({ path: r.path, line: Number(r.line), title: r.title, kind: r.kind, commit: r.commit_id, date: r.date, snippet: r.snip.replace(/\s+/g, ' ').trim(), score: r.score }));
  } finally { db.close(); }
}
