/**
 * Conversations held with a coding agent outside the product: read from where each program keeps
 * them, so they can be listed and carried on from the Agents tab. Nothing is copied until one is opened.
 */
import { execFile } from 'node:child_process';
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { invocation, which } from '../agents/providers.ts';
import type { PaneProvider } from './adapters.ts';
import { fitOpencode } from './opencode.ts';

export interface Outside {
  id: string; title: string; at: number; file?: string;
  /** The folder it was held in, when the program records it. */
  dir?: string;
  /** Held in another project; absent for this workspace and the folders inside it. */
  elsewhere?: boolean;
}

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

/** The most conversations listed for an account, newest first. */
const MOST = 15;
/** Files read before giving up on finding more of this workspace's. */
const LOOK = 200;
/** Enough of a file to find what it is about without reading a long conversation whole. */
const HEAD = 256 * 1024;

const same = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();
/** The workspace itself or a folder inside it. */
const within = (dir: string, root: string): boolean => same(dir, root) || resolve(dir).toLowerCase().startsWith(`${resolve(root).toLowerCase()}${sep}`);
const names = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const when = (file: string): number => { try { return statSync(file).mtimeMs; } catch { return 0; } };

function head(file: string, size = HEAD): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.alloc(size);
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, size, 0));
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

function records(text: string): Json[] {
  return text.split('\n').flatMap((l): Json[] => { try { return l.trim() ? [JSON.parse(l) as Json] : []; } catch { return []; } });
}

/** The words of a message, whether it is held as text or as parts; each part a program wrote for itself is left out. */
function words(content: unknown): string {
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((c) => (typeof (c as Json)?.text === 'string' ? (c as Json).text as string : '')) : [];
  return parts.filter((t) => !t.trimStart().startsWith('<')).join('\n').trim();
}

export interface Said { mine: boolean; text: string }

/** What was said, from one record of a provider's file; null for everything else in it. */
function said(provider: PaneProvider, r: Json): Said | null {
  let mine: boolean | undefined;
  let content: unknown;
  if (provider === 'claude') {
    if (r.isMeta || r.isSidechain || (r.type !== 'user' && r.type !== 'assistant')) return null;
    mine = r.type === 'user';
    content = (r.message as Json | undefined)?.content;
  } else if (provider === 'codex') {
    const p = (r.payload ?? {}) as Json;
    if (r.type !== 'response_item' || p.type !== 'message' || (p.role !== 'user' && p.role !== 'assistant')) return null;
    mine = p.role === 'user';
    content = p.content;
  } else {
    if (r.type !== 'user' && r.type !== 'gemini') return null;
    mine = r.type === 'user';
    content = r.content;
  }
  const text = words(content);
  return text ? { mine: mine!, text } : null;
}

const firstAsked = (provider: PaneProvider, found: Json[]): string => found.map((r) => said(provider, r)).find((s) => s?.mine)?.text ?? '';
const titled = (text: string): string => text.split('\n')[0]!.slice(0, 48);

/** The end of a file, where a program writes what it learned late, such as the title. */
function tail(file: string, size = HEAD): string {
  let fd: number | undefined;
  try {
    const length = statSync(file).size;
    fd = openSync(file, 'r');
    const buffer = Buffer.alloc(Math.min(size, length));
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, length - buffer.length));
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

interface Held { file: string; dir?: string; here?: boolean }

/** Every file that may hold a conversation, newest first. `here` is set where its folder alone says so. */
function files(provider: PaneProvider, root: string, env: Env, home: string): Held[] {
  let found: Held[] = [];
  if (provider === 'claude') {
    const projects = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects');
    const mine = resolve(root).replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
    found = names(projects).flatMap((p) => names(join(projects, p)).filter((n) => n.endsWith('.jsonl')).map((n): Held => ({ file: join(projects, p, n), here: p.toLowerCase() === mine })));
  } else if (provider === 'codex') {
    const walk = (dir: string, depth: number): string[] => names(dir).flatMap((n) => (n.endsWith('.jsonl') ? [join(dir, n)] : depth ? walk(join(dir, n), depth - 1) : []));
    found = walk(join(env.CODEX_HOME || join(home, '.codex'), 'sessions'), 3).map((file) => ({ file }));
  } else if (provider === 'gemini') {
    const tmp = join(env.GEMINI_CLI_HOME || home, '.gemini', 'tmp');
    found = names(tmp).flatMap((n) => {
      const dir = head(join(tmp, n, '.project_root'), 4096).trim();
      return dir ? names(join(tmp, n, 'chats')).filter((f) => /\.jsonl?$/.test(f)).map((f): Held => ({ file: join(tmp, n, 'chats', f), dir })) : [];
    });
  }
  const at = new Map(found.map((h) => [h.file, when(h.file)]));
  return found.sort((a, b) => at.get(b.file)! - at.get(a.file)!);
}

function fromFile(provider: PaneProvider, held: Held, root: string): Outside | null {
  const { file } = held;
  const found = records(head(file));
  let id: unknown;
  let dir: string | undefined = held.dir;
  if (provider === 'claude') {
    id = file.split(/[\\/]/).at(-1)!.replace(/\.jsonl$/, '');
    const cwd = found.find((r) => typeof r.cwd === 'string')?.cwd;
    dir = typeof cwd === 'string' ? cwd : undefined;
  } else if (provider === 'codex') {
    const meta = (found.find((r) => r.type === 'session_meta')?.payload ?? {}) as Json;
    if (typeof meta.cwd !== 'string') return null;
    dir = meta.cwd;
    id = meta.id;
  } else id = found.find((r) => typeof r.sessionId === 'string')?.sessionId;
  const titleIn = (list: Json[]) => list.filter((r) => r.type === 'ai-title').at(-1)?.aiTitle;
  const named = provider === 'claude' ? titleIn(records(tail(file))) ?? titleIn(found) : undefined;
  const title = titled(typeof named === 'string' && named ? named : firstAsked(provider, found));
  if (typeof id !== 'string' || !id || !title) return null;
  const here = held.here || (dir !== undefined && within(dir, root));
  return { id, title, at: when(file), file, ...(dir ? { dir } : {}), ...(here ? {} : { elsewhere: true }) };
}

export type Run = (args: string[], cwd: string, env: Env) => Promise<string>;

const opencode: Run = async (args, cwd, env) => {
  const path = await which(env.ONECREW_AGENT_OPENCODE_COMMAND ?? 'opencode');
  if (!path) return '';
  const run = invocation(path, fitOpencode(args, path));
  return new Promise((done) => { execFile(run.file, run.args, { cwd, env: env as NodeJS.ProcessEnv, windowsHide: true, timeout: 20_000, maxBuffer: 4_000_000 }, (err, stdout) => done(err ? '' : String(stdout))); });
};

/** The conversations of a provider, newest first: those of this workspace, then those of other projects. */
export async function listOutside(provider: PaneProvider, root: string, env: Env = process.env, home: string = homedir(), run: Run = opencode): Promise<Outside[]> {
  if (provider === 'opencode') {
    try {
      const list = JSON.parse(await run(['session', 'list', '--format', 'json', '--max-count', String(MOST), '--standalone'], root, env)) as Json[];
      return list.filter((s) => typeof s.id === 'string')
        .map((s): Outside => ({ id: s.id as string, title: titled(String(s.title ?? s.id)), at: Number(s.updated) || 0, ...(typeof s.directory === 'string' ? { dir: s.directory, ...(within(s.directory, root) ? {} : { elsewhere: true }) } : {}) }))
        .sort((a, b) => Number(!!a.elsewhere) - Number(!!b.elsewhere));
    } catch { return []; }
  }
  const here: Outside[] = [];
  const elsewhere: Outside[] = [];
  let looked = 0;
  for (const held of files(provider, root, env, home)) {
    // Each group is full at its own limit; the cap keeps a long history from being read whole.
    if (here.length >= MOST || (++looked > LOOK && here.length)) break;
    const one = fromFile(provider, held, root);
    if (one && !one.elsewhere) here.push(one);
    else if (one && elsewhere.length < MOST) elsewhere.push(one);
  }
  return [...here, ...elsewhere];
}

/** The latest messages of a conversation, as the transcript writes them. */
export function history(provider: PaneProvider, one: Outside, most = 30): string[] {
  if (!one.file) return [];
  let text = '';
  try { text = statSync(one.file).size > 8_000_000 ? head(one.file, 8_000_000) : readFileSync(one.file, 'utf8'); } catch { return []; }
  return records(text).flatMap((r) => { const s = said(provider, r); return s ? [s] : []; }).slice(-most)
    .flatMap((s) => (s.mine ? ['', `you> ${s.text.split('\n').join('\n     ')}`] : s.text.split('\n')));
}
