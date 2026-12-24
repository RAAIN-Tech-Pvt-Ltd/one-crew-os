/**
 * What the files already say, surfaced: debugging leftovers, silenced warnings, skipped tests, environment variables
 * nobody wrote down, the files that change most, and oversized or duplicated ones. Each finding names its file and
 * line. These are text and history heuristics, so they point at things to read; they do not prove a defect.
 * Read only. Of environment files only the example ones are opened, and only variable names are reported.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { git } from '../standards/checks.ts';
import { clean } from '../work/model.ts';
import type { Level, Report, Row } from './report.ts';

const SKIP_PATH = /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|\.next|__generated__|generated)(\/|$)|\.(min\.(js|css)|lock|map|snap)$|(^|\/)package-lock\.json$|(^|\/)pnpm-lock\.yaml$/i;
export const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php|swift|dart|scala|c|h|cc|cpp|hpp|vue|svelte|sh|ps1)$/i;
export const TEST_PATH = /(^|\/)(tests?|__tests__|e2e|spec|fixtures)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$|Tests?\.(cs|java|kt)$/i;
const LISTED = 15;

export function sourceFiles(root: string): string[] {
  return git(root, ['-c', 'core.quotepath=false', 'ls-files']).split(/\r?\n/).filter((f) => f && !SKIP_PATH.test(f));
}

export function readSource(root: string, file: string, max = 400_000): string | null {
  try {
    if (statSync(join(root, file)).size > max) return null;
    const t = readFileSync(join(root, file), 'utf8');
    return t.includes('\u0000') ? null : t;
  } catch {
    return null;
  }
}

interface Hit {
  file: string;
  line: number;
  what: string;
  /** Whether someone wrote down why it is there. */
  explained?: boolean;
}

const at = (h: Hit): string => `${h.file}:${h.line}`;

function listing(hits: Hit[], level: Level): Row[] {
  const rows: Row[] = hits.slice(0, LISTED).map((h) => ({ level, label: at(h), detail: h.what }));
  if (hits.length > LISTED) rows.push({ level: 'info', label: `and ${hits.length - LISTED} more`, detail: 'use --json for all of them' });
  return rows;
}

function eachLine(root: string, keep: (f: string) => boolean, visit: (line: string, i: number, lines: string[], file: string) => void): number {
  let scanned = 0;
  for (const f of sourceFiles(root)) {
    if (!CODE.test(f) || !keep(f)) continue;
    const t = readSource(root, f);
    if (t === null) continue;
    scanned++;
    t.split(/\r?\n/).forEach((l, i, lines) => visit(l, i, lines, f));
  }
  return scanned;
}

/** Where a line's comment starts, ignoring markers inside quotes; -1 when it has none. */
export function commentAt(line: string): number {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '#' || (c === '/' && (line[i + 1] === '/' || line[i + 1] === '*')) || line.startsWith('<!--', i)) return i;
  }
  return -1;
}

const COMMENT_LINE = /^\s*(\/\/|#(?!\[|!)|\/\*|\*)/;

const commentAbove = (lines: string[], i: number, directive: RegExp): boolean => {
  const above = lines[i - 1] ?? '';
  return COMMENT_LINE.test(above) && !directive.test(above) && above.replace(/[^A-Za-z]/g, '').length >= 6;
};

const said = (rest: string): boolean => rest.replace(/\*\/|-->/g, '').replace(/^[\s\-–—:#/*(]+/, '').replace(/[^A-Za-z]/g, '').length >= 6;

// ---- leftovers ------------------------------------------------------------------------------------------------------

export function leftovers(root: string): Report {
  const conflicts: Hit[] = [];
  const focused: Hit[] = [];
  const breaks: Hit[] = [];
  const printing = new Map<string, number>();
  for (const f of sourceFiles(root)) {
    const t = readSource(root, f);
    if (t === null || !/^<<<<<<< /m.test(t) || !/^>>>>>>> /m.test(t)) continue;
    const i = t.split(/\r?\n/).findIndex((l) => l.startsWith('<<<<<<< '));
    conflicts.push({ file: f, line: i + 1, what: 'unresolved merge conflict' });
  }
  const scanned = eachLine(root, () => true, (l, i, _lines, f) => {
    const js = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte)$/i.test(f);
    const hit = (what: string): Hit => ({ file: f, line: i + 1, what });
    if (TEST_PATH.test(f)) {
      if (js && /^\s*(?:(?:it|test|describe)\.only|fit|fdescribe)\s*\(/.test(l)) focused.push(hit('only this test runs; the rest are skipped without saying so'));
      return;
    }
    if (js && /^\s*debugger\s*;?\s*$/.test(l)) breaks.push(hit('debugger statement'));
    else if (/\.py$/i.test(f) && /^\s*(breakpoint\(\)|(import pdb;\s*)?i?pdb\.set_trace\(\))/.test(l)) breaks.push(hit('Python breakpoint'));
    else if (/\.rb$/i.test(f) && /^\s*(binding\.pry|byebug|binding\.irb)\b/.test(l)) breaks.push(hit('Ruby breakpoint'));
    else if (/\.php$/i.test(f) && /^\s*(var_dump|dd|dump)\s*\(/.test(l)) breaks.push(hit('PHP dump'));
    else if (js && /^\s*console\.(log|debug)\s*\(/.test(l)) printing.set(f, (printing.get(f) ?? 0) + 1);
  });
  const rows: Row[] = [];
  const section = (hits: Hit[], level: Level, label: string, fix: string, none: string): void => {
    if (!hits.length) { rows.push({ level: 'pass', label: none }); return; }
    rows.push({ level, label: `${hits.length} ${label}`, detail: hits.slice(0, 3).map(at).join(', '), fix }, ...listing(hits, 'info'));
  };
  section(conflicts, 'fail', 'file(s) with merge conflict markers', 'resolve them', 'no merge conflict markers');
  section(focused, 'fail', 'focused test(s)', 'remove .only', 'no focused test');
  section(breaks, 'warn', 'breakpoint(s) or dump(s) in shipped code', 'remove them', 'no breakpoint or dump');
  const prints = [...printing.entries()].sort((a, b) => b[1] - a[1]);
  if (prints.length) rows.push({ level: 'info', label: `console.log or console.debug in ${prints.length} non-test file(s)`, detail: `${prints.slice(0, 5).map(([f, n]) => `${f} ${n}`).join(', ')} (fine in a command line tool; check the rest)` });
  return { title: 'insights: leftovers', rows, notes: [`${scanned} source files read.`] };
}

// ---- suppressions and skipped tests -------------------------------------------------------------------------------

/** Each captures what follows the directive and its rule names: that is where a reason is written. */
const SUPPRESSIONS: [string, RegExp][] = [
  ['eslint-disable', /eslint-disable(?:-next-line|-line)?(?:\s+[@\w/-]+(?:\s*,\s*[@\w/-]+)*)?(.*)$/],
  ['TypeScript suppression', /@ts-(?:ignore|expect-error|nocheck)(.*)$/],
  ['biome-ignore', /biome-ignore\s+[\w/]+(.*)$/],
  ['noqa', /\bnoqa(?::\s*[A-Z]+\d+(?:\s*,\s*[A-Z]+\d+)*)?(.*)$/],
  ['type: ignore', /type:\s*ignore(?:\[[^\]]*\])?(.*)$/],
  ['pylint disable', /pylint:\s*disable(?:-next)?=[\w-]+(?:\s*,\s*[\w-]+)*(.*)$/],
  ['nolint', /\bnolint(?::[\w,-]+)?(.*)$/],
  ['rubocop disable', /rubocop:disable\s+[\w/]+(?:\s*,\s*[\w/]+)*(.*)$/],
  ['phpstan ignore', /@phpstan-ignore(?:-next-line|-line)?(.*)$/],
  ['NOSONAR', /\bNOSONAR\b(.*)$/],
];
const ANNOTATIONS: [string, RegExp][] = [
  ['Rust allow', /^\s*#!?\[allow\([^)]*\)\]\s*(.*)$/],
  ['SuppressWarnings', /^\s*@Suppress(?:Warnings)?\([^)]*\)\s*(.*)$/],
];

export function suppressions(root: string): Report {
  const hits: Hit[] = [];
  eachLine(root, () => true, (l, i, lines, f) => {
    const c = commentAt(l);
    for (const [name, re] of [...ANNOTATIONS, ...SUPPRESSIONS]) {
      const code = ANNOTATIONS.some(([n]) => n === name);
      const m = code ? re.exec(l) : c >= 0 ? re.exec(l.slice(c)) : null;
      if (!m) continue;
      hits.push({ file: f, line: i + 1, what: name, explained: said(m[1] ?? '') || commentAbove(lines, i, re) });
      return;
    }
  });
  return explainedReport('insights: suppressions', hits, 'silenced warning(s)', 'say why on the same line or the line above, or fix the cause');
}

const SKIPS: [RegExp, boolean][] = [
  [/^\s*(?:it|test|describe)\.(?:skip|todo)\s*\(/, false],
  [/^\s*x(?:it|test|describe)\s*\(/, false],
  [/^\s*(?:it|test)\s*\(.*\{\s*skip:\s*true\b/, false],
  [/^\s*@pytest\.mark\.(?:skip|skipif|xfail)\b.*reason\s*=/, true],
  [/^\s*@pytest\.mark\.(?:skip|xfail)(?:\(\s*\))?\s*(?:#.*)?$/, false],
  [/^\s*(?:self\.skipTest|pytest\.skip|t\.Skip|t\.Skipf)\s*\(\s*['"`]/, true],
  [/^\s*(?:t\.Skip|t\.SkipNow|pytest\.skip)\s*\(\s*\)/, false],
  [/^\s*@(?:Ignore|Disabled)\s*\(\s*['"]/, true],
  [/^\s*@(?:Ignore|Disabled)\b/, false],
  [/^\s*#\[ignore\s*=/, true],
  [/^\s*#\[ignore\]/, false],
];

export function skippedTests(root: string): Report {
  const hits: Hit[] = [];
  eachLine(root, (f) => TEST_PATH.test(f) || /\.rs$/i.test(f), (l, i, lines, f) => {
    const found = SKIPS.find(([re]) => re.test(l));
    if (!found) return;
    const c = commentAt(l);
    hits.push({ file: f, line: i + 1, what: clean(l.trim(), 90), explained: found[1] || (c >= 0 && said(l.slice(c))) || commentAbove(lines, i, found[0]) });
  });
  return explainedReport('insights: skipped tests', hits, 'skipped test(s)', 'say why it is skipped and when it comes back, or delete it');
}

function explainedReport(title: string, hits: Hit[], noun: string, fix: string): Report {
  if (!hits.length) return { title, rows: [{ level: 'pass', label: `no ${noun}` }] };
  const bare = hits.filter((h) => !h.explained);
  const kinds = new Map<string, number>();
  for (const h of hits) kinds.set(h.what, (kinds.get(h.what) ?? 0) + 1);
  const rows: Row[] = [{ level: 'info', label: `${hits.length} ${noun}`, detail: title.endsWith('suppressions') ? [...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') : `in ${new Set(hits.map((h) => h.file)).size} file(s)` }];
  rows.push(bare.length ? { level: 'warn', label: `${bare.length} of ${hits.length} ${noun} with no reason given`, detail: bare.slice(0, 3).map(at).join(', '), fix } : { level: 'pass', label: 'every one says why' }, ...listing(bare, 'info'));
  return { title, rows };
}

// ---- environment variables ---------------------------------------------------------------------------------------

const ENV_READS = [
  /\b(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]+)/g,
  /\b(?:process\.env|import\.meta\.env)\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g,
  /\bos\.environ(?:\.get\(|\[)\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /\b(?:os\.getenv|os\.Getenv|os\.LookupEnv|System\.getenv|Environment\.GetEnvironmentVariable|env::var|getenv)\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
  /\bENV(?:\[|\.fetch\()\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
];
/** Set by the system, the shell or CI, so a project does not document them. */
const AMBIENT = /^(PATH|PATHEXT|HOME|USER|USERNAME|USERPROFILE|SHELL|PWD|TERM|LANG|TZ|TMP|TEMP|TMPDIR|CI|NODE_ENV|NODE_OPTIONS|DEBUG|NO_COLOR|FORCE_COLOR|APPDATA|LOCALAPPDATA|PROGRAMFILES|SYSTEMROOT|COMSPEC|EDITOR|VISUAL|HOSTNAME|COLUMNS|LINES|(XDG|GITHUB|RUNNER|NPM)_[A-Z0-9_]+)$/;
const EXAMPLE_ENV = /(^|\/)(\.env\.(example|sample|template|dist)|[^/]*\.env\.(example|sample|template)|(example|sample)\.env|env\.example)$/i;

export function envVars(root: string): Report {
  const reads = new Map<string, Hit>();
  eachLine(root, (f) => !TEST_PATH.test(f), (l, i, _lines, f) => {
    if (COMMENT_LINE.test(l)) return;
    for (const re of ENV_READS) for (const m of l.matchAll(re)) {
      const name = m[1] as string;
      if (!AMBIENT.test(name) && !reads.has(name)) reads.set(name, { file: f, line: i + 1, what: name });
    }
  });
  const examples = sourceFiles(root).filter((f) => EXAMPLE_ENV.test(f));
  const listed = new Map<string, string>();
  for (const f of examples) for (const m of (readSource(root, f) ?? '').matchAll(/^\s*#?\s*(?:export\s+)?([A-Z][A-Z0-9_]+)\s*=/gm)) listed.set(m[1] as string, f);
  const title = 'insights: environment variables';
  if (!reads.size && !examples.length) return { title, rows: [{ level: 'pass', label: 'no environment variable is read' }] };
  const rows: Row[] = [{ level: 'info', label: `${reads.size} variable(s) read by the code`, detail: examples.length ? `documented in ${examples.slice(0, 4).join(', ')}` : '' }];
  const missing = [...reads.values()].filter((h) => !listed.has(h.what)).sort((a, b) => a.what.localeCompare(b.what));
  if (!examples.length) rows.push({ level: 'warn', label: 'no example environment file', detail: missing.slice(0, 8).map((h) => h.what).join(', '), fix: 'add .env.example with each name and a placeholder, never a real value' });
  else if (missing.length) rows.push({ level: 'warn', label: `${missing.length} variable(s) are read and not documented`, detail: missing.slice(0, 8).map((h) => h.what).join(', '), fix: 'add them to the example file with placeholders' });
  else rows.push({ level: 'pass', label: 'every variable read is documented' });
  rows.push(...missing.slice(0, LISTED).map((h): Row => ({ level: 'info', label: h.what, detail: `first read at ${at(h)}` })));
  const unused = [...listed.keys()].filter((n) => !reads.has(n)).sort();
  if (unused.length) rows.push({ level: 'info', label: `${unused.length} documented variable(s) no code reads`, detail: `${unused.slice(0, 8).join(', ')} (a tool or deploy file may still use them)` });
  return { title, rows, notes: ['Names only. Real environment files were not opened.'] };
}

// ---- hotspots ------------------------------------------------------------------------------------------------------

interface Churn {
  file: string;
  commits: number;
  authors: number;
  lines: number;
}

export function hotspots(root: string, months = 12): Report {
  const title = `insights: hotspots (last ${months} months)`;
  const log = git(root, ['-c', 'core.quotepath=false', 'log', '--no-merges', '--no-renames', `--since=${months} months ago`, '-n', '3000', '--name-only', '--pretty=format:%x01%ae']);
  const code = new Set(sourceFiles(root).filter((f) => CODE.test(f)));
  const seen = new Map<string, { commits: number; authors: Set<string> }>();
  const commits: string[][] = [];
  const everyone = new Set<string>();
  for (const block of log.split('\x01').filter(Boolean)) {
    const [author = '', ...names] = block.split(/\r?\n/);
    everyone.add(author);
    const files = names.filter((n) => code.has(n));
    commits.push(files);
    for (const f of files) {
      const v = seen.get(f) ?? { commits: 0, authors: new Set<string>() };
      v.commits++;
      v.authors.add(author);
      seen.set(f, v);
    }
  }
  if (!seen.size) return { title, rows: [{ level: 'skip', label: 'no history of source files here', detail: 'a git repository with commits is needed' }] };
  const churn: Churn[] = [...seen.entries()].map(([file, v]) => ({ file, commits: v.commits, authors: v.authors.size, lines: (readSource(root, file, 2_000_000) ?? '').split('\n').length }));
  const hot = churn.filter((c) => c.commits >= 3).sort((a, b) => b.commits * b.lines - a.commits * a.lines).slice(0, 8);
  const rows: Row[] = [{ level: 'info', label: `${commits.length} commit(s), ${seen.size} source file(s) changed`, detail: `${everyone.size} author(s)` }];
  if (!hot.length) rows.push({ level: 'pass', label: 'no source file changed three times or more' });
  for (const h of hot) rows.push({ level: 'info', label: h.file, detail: `${h.commits} changes, ${h.lines} lines${everyone.size > 1 && h.authors === 1 ? ', only one person has changed it' : ''}` });
  // Pairs that nearly always change together. Sweeping commits say nothing about coupling, so they are left out.
  const together = new Map<string, number>();
  for (const files of commits) {
    if (files.length < 2 || files.length > 20) continue;
    const sorted = [...files].sort();
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const key = `${sorted[i]}\0${sorted[j]}`;
      together.set(key, (together.get(key) ?? 0) + 1);
    }
  }
  const coupled = [...together.entries()].map(([key, n]) => {
    const [a = '', b = ''] = key.split('\0');
    return { a, b, n, share: n / Math.min(seen.get(a)!.commits, seen.get(b)!.commits) };
  }).filter((p) => p.n >= 5 && p.share >= 0.7 && TEST_PATH.test(p.a) === TEST_PATH.test(p.b)).sort((x, y) => y.n - x.n).slice(0, 5);
  for (const p of coupled) rows.push({ level: 'info', label: 'change together', detail: `${p.a} and ${p.b}: ${p.n} commits, ${Math.round(p.share * 100)}% of the time` });
  return { title, rows, notes: ['Large files that change often are where a refactor or a test pays back first. Author names are counted, not shown.'] };
}

// ---- size and duplicates ---------------------------------------------------------------------------------------

export function sizes(root: string): Report {
  const long: { file: string; lines: number }[] = [];
  const same = new Map<string, string[]>();
  const heavy: { file: string; bytes: number }[] = [];
  for (const f of sourceFiles(root)) {
    let bytes: number;
    try { bytes = statSync(join(root, f)).size; } catch { continue; }
    if (bytes > 1_000_000) heavy.push({ file: f, bytes });
    if (bytes < 300 || bytes > 2_000_000) continue;
    const t = readSource(root, f, 2_000_000);
    if (t === null) continue;
    if (CODE.test(f)) {
      const lines = t.split('\n').length;
      if (lines > 500) long.push({ file: f, lines });
    }
    if (CODE.test(f) || ['.md', '.json', '.yml', '.yaml', '.css', '.html', '.sql'].includes(extname(f).toLowerCase())) {
      const key = createHash('sha1').update(t.replace(/\r\n/g, '\n')).digest('hex');
      same.set(key, [...(same.get(key) ?? []), f]);
    }
  }
  long.sort((a, b) => b.lines - a.lines);
  heavy.sort((a, b) => b.bytes - a.bytes);
  const copies = [...same.values()].filter((v) => v.length > 1);
  const rows: Row[] = [];
  rows.push(long.length
    ? { level: long.some((x) => x.lines > 1000) ? 'warn' : 'info', label: `${long.length} source file(s) over 500 lines`, detail: long.slice(0, 5).map((x) => `${x.file} ${x.lines}`).join(', '), fix: 'long files are harder to review and to give an agent; split the ones that also change often' }
    : { level: 'pass', label: 'no source file over 500 lines' });
  rows.push(copies.length
    ? { level: 'info', label: `${copies.length} set(s) of identical files`, detail: copies.slice(0, 3).map((v) => v.slice(0, 3).join(' = ')).join('; ') }
    : { level: 'pass', label: 'no identical files' });
  rows.push(heavy.length
    ? { level: 'warn', label: `${heavy.length} tracked file(s) over 1 MB`, detail: heavy.slice(0, 4).map((x) => `${x.file} ${(x.bytes / 1e6).toFixed(1)} MB`).join(', '), fix: 'use git LFS or keep them out of the repository' }
    : { level: 'pass', label: 'no tracked file over 1 MB' });
  return { title: 'insights: size', rows };
}

// ---- overview ------------------------------------------------------------------------------------------------------

export const VIEWS: Record<string, { what: string; run: (root: string) => Report }> = {
  leftovers: { what: 'conflict markers, focused tests, breakpoints', run: leftovers },
  suppressions: { what: 'silenced warnings, and which say why', run: suppressions },
  skipped: { what: 'skipped tests, and which say why', run: skippedTests },
  env: { what: 'variables read and not documented', run: envVars },
  hotspots: { what: 'files that change most, and together', run: (root) => hotspots(root) },
  size: { what: 'long, identical and heavy files', run: sizes },
};

const RANK: Record<Level, number> = { fail: 4, warn: 3, info: 2, pass: 1, skip: 0 };

/** One view by name, or one line for each with the command that shows more. */
export function insights(root: string, name?: string): Report {
  if (name) {
    const view = VIEWS[name];
    if (!view) throw new Error(`no insight '${name}'. Choose one of: ${Object.keys(VIEWS).join(', ')}`);
    return view.run(root);
  }
  const rows: Row[] = Object.entries(VIEWS).map(([id, view]) => {
    const report = view.run(root);
    const worst = report.rows.reduce((a, b) => (RANK[b.level] > RANK[a.level] ? b : a));
    // With nothing wrong, the first row is the view's own summary.
    const top = RANK[worst.level] >= RANK.warn ? worst : report.rows[0]!;
    const level: Level = RANK[worst.level] >= RANK.warn ? worst.level : top.level;
    const detail = id === 'hotspots' && report.rows[1] ? `${top.label}; most worked: ${report.rows[1].label}` : top.label;
    return { level, label: id.padEnd(13), detail, fix: `onecrew insights ${id}` };
  });
  return { title: 'insights', rows, notes: ['More: onecrew insights <name>   TODO and FIXME: onecrew todos   Heuristics: read a finding before acting on it.'] };
}
