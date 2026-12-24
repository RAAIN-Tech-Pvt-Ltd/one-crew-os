/**
 * The instruction files agents read (ADR 0004): `CLAUDE.md` and `.claude/rules/*.md` hold the rules; `AGENTS.md`,
 * `GEMINI.md` and `.github/copilot-instructions.md` are pointers that only list paths. `governance files` lists them for
 * the repository and each project folder above a scope; `governance instruction add|remove` changes one line of a rule
 * file, as a dry run unless `--apply`. A pointer is never edited here, a line that looks like a secret is refused, and a
 * rule file is never created outside `.claude/rules`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { findSecrets } from './secrets.ts';

export type FileKind = 'instructions' | 'rule file' | 'local' | 'pointer';
export interface InstructionFile { path: string; scope: string; kind: FileKind; lines: number; title?: string }
export interface TextChange { file: string; before: string; after: string; summary: string }

const POINTERS = ['AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md'];
const INSTRUCTIONS = ['CLAUDE.md', '.claude/CLAUDE.md'];
const MAX_LINE = 300;

const rel = (root: string, p: string): string => relative(resolve(root), resolve(p)).split(sep).join('/');
const inside = (root: string, p: string): string => {
  const r = rel(root, p);
  if (r.startsWith('..') || r === '') throw new Error(`${p} is outside the repository`);
  return r;
};

/** The repository and every folder between it and `scope`, outermost first. */
function folders(root: string, scope: string): string[] {
  const s = scope ? inside(root, join(root, scope)) : '';
  const parts = s ? s.split('/') : [];
  return ['', ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))];
}

function describe(root: string, path: string, scope: string, kind: FileKind): InstructionFile {
  const text = readFileSync(join(root, path), 'utf8');
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
  return { path, scope, kind, lines: text.split('\n').filter((l) => l.trim()).length, ...(title ? { title } : {}) };
}

/** Every instruction file that applies to `scope`, outermost folder first. */
export function instructionFiles(root: string, scope = ''): InstructionFile[] {
  const out: InstructionFile[] = [];
  for (const dir of folders(root, scope)) {
    const at = (f: string): string => (dir ? `${dir}/${f}` : f);
    for (const f of INSTRUCTIONS) if (existsSync(join(root, at(f)))) out.push(describe(root, at(f), dir, 'instructions'));
    if (existsSync(join(root, at('CLAUDE.local.md')))) out.push(describe(root, at('CLAUDE.local.md'), dir, 'local'));
    const rules = join(root, at('.claude/rules'));
    if (existsSync(rules)) for (const f of readdirSync(rules).filter((x) => x.endsWith('.md')).sort()) out.push(describe(root, at(`.claude/rules/${f}`), dir, 'rule file'));
    for (const f of POINTERS) if (existsSync(join(root, at(f)))) out.push(describe(root, at(f), dir, 'pointer'));
  }
  return out;
}

/** Checks the target of an edit and returns its path relative to the repository. */
function editable(root: string, file: string): string {
  const r = inside(root, join(root, file));
  const name = r.split('/').pop()!;
  if (POINTERS.some((p) => r === p || r.endsWith(`/${p}`))) throw new Error(`${r} is a pointer: it lists paths and holds no rules (ADR 0004). Put the rule in CLAUDE.md or .claude/rules/`);
  if (name === 'CLAUDE.local.md') throw new Error(`${r} is the person's own, uncommitted file; edit it by hand`);
  const ok = name === 'CLAUDE.md' || (/(^|\/)\.claude\/rules\/[a-z0-9][a-z0-9._-]*\.md$/.test(r));
  if (!ok) throw new Error(`${r} is not an instruction file: use CLAUDE.md or .claude/rules/<name>.md`);
  return r;
}

const checkLine = (line: string): string => {
  const t = line.trim();
  if (!t) throw new Error('the line is empty');
  if (t.includes('\n')) throw new Error('one line at a time');
  if (t.length > MAX_LINE) throw new Error(`a rule line is at most ${MAX_LINE} characters`);
  const s = findSecrets(t);
  if (s.length) throw new Error(`refused: the line looks like a secret (${s.join(', ')}); secrets never go in instruction files`);
  return t;
};

const asItem = (t: string): string => (/^(-|\*|\d+\.)\s/.test(t) ? t : `- ${t}`);

/** What adding one rule line would change. A new rule file starts with a heading named after it. */
export function planInstructionAdd(root: string, file: string, line: string): TextChange {
  const r = editable(root, file);
  const item = asItem(checkLine(line));
  const path = join(root, r);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (before.split('\n').some((l) => l.trim() === item)) throw new Error(`${r} already has that line`);
  const head = before ? '' : `# ${r.split('/').pop()!.replace(/\.md$/, '').replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())}\n\n`;
  const body = before && !before.endsWith('\n') ? `${before}\n` : before;
  return { file: path, before, after: `${head}${body}${item}\n`, summary: `${before ? 'add to' : 'create'} ${r}: ${item}` };
}

/** What removing one rule line would change. */
export function planInstructionRemove(root: string, file: string, line: string): TextChange {
  const r = editable(root, file);
  const path = join(root, r);
  if (!existsSync(path)) throw new Error(`no ${r}`);
  const before = readFileSync(path, 'utf8');
  const want = line.trim();
  const lines = before.split('\n');
  const i = lines.findIndex((l) => l.trim() === want || l.trim() === asItem(want));
  if (i < 0) throw new Error(`${r} has no line '${want}'`);
  return { file: path, before, after: [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n'), summary: `remove from ${r}: ${lines[i]!.trim()}` };
}

export function applyText(c: TextChange): void {
  mkdirSync(dirname(c.file), { recursive: true });
  writeFileSync(c.file, c.after, 'utf8');
}

/** The lines that differ, with - and + in front. */
export function textDiff(c: TextChange): string[] {
  const a = c.before.split('\n'); const b = c.after.split('\n');
  const gone = a.filter((l) => !b.includes(l)).map((l) => `- ${l}`);
  const added = b.filter((l) => !a.includes(l) && l.trim()).map((l) => `+ ${l}`);
  return [...gone, ...added];
}
