/**
 * `onecrew docs feature`: capability records kept with the code. A record is created and reviewed by convention - the
 * same change that builds a capability updates its record - and the checks keep both sides honest: the structure is
 * validated, the review date cannot go stale silently, and the missing ones are listed rather than hunted for.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { websitePages } from './workspace.ts';

const today = (): string => new Date().toISOString().slice(0, 10);
const slug = (n: string): string | undefined => (/^[a-z0-9][a-z0-9-]{1,39}$/.test(n) ? n : undefined);
const title = (n: string): string => n.split('-').map((w) => w[0]?.toUpperCase() + w.slice(1)).join(' ');
const recordFile = (root: string, n: string): string => join(root, '.docs', 'features', `${n}.md`);
const pageFile = (root: string, n: string): string => join(websitePages(root), `${n}.md`);

export const DOCS_HELP = `onecrew docs feature new <name> [--page]   create a capability record (.docs/features), and with --page a public stub
onecrew docs feature update <name> [--status "text"]   set the status and stamp the review date
onecrew docs feature list [--missing]   every record with its status and age; --missing: built public pages and commands without a record
The record is the source of truth for what a capability does and what is honestly not built.`;

const RECORD = (name: string): string => `# ${title(name)}

| Owner | Status | Last reviewed |
| --- | --- | --- |
| Maintainer | Built | ${today()} |

## What works

- Nothing recorded yet: this is a stub. Write what the capability does, and name the command, file or test that proves each line.

## Not built

- Say what is honestly not there. An empty section reads as "complete", which is a claim.
`;

const PAGE = (name: string): string => `---
title: ${title(name)}
section: Docs
order: 99
status: built
summary: A stub for the capability's public page; the record under .docs/features is the source of truth.
---

# ${title(name)}

This page is a stub. What the capability does, and what is honestly not built, lives in the
[capability record](../records/docs/features/${name}.html) and is kept with the code that implements it.
`;

/** Reads a record's table row: the owner, the status text and the review date. */
function readRecord(root: string, name: string): { status: string; reviewed: string } | undefined {
  try {
    const text = readFileSync(recordFile(root, name), 'utf8');
    const row = /^\|\s*([^|]+)\|\s*([^|]+)\|\s*(\d{4}-\d{2}-\d{2})\s*\|/m.exec(text);
    if (!row) return undefined;
    return { status: row[2]!.trim(), reviewed: row[3]!.trim() };
  } catch { return undefined; }
}

/** The command words a help text names: the first word of each indented line, in order, once each. */
export function helpCommands(help: string): string[] {
  const words = help.split(/\r?\n/).map((l) => /^ {2}([a-z][a-z-]*)(?=\s|$)/.exec(l)?.[1]).filter((w): w is string => Boolean(w));
  return [...new Set(words)];
}

/**
 * The commands no capability record mentions, either as `onecrew <command>` or in a code span that starts with it. A
 * generated record (its status says so, like the parity table that lists every command) describes no capability, so it
 * does not count.
 */
export function unrecordedCommands(root: string, commands: string[]): string[] {
  const dir = join(root, '.docs', 'features');
  const text = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('_') && f !== 'README.md')
    .filter((f) => !/generated/i.test(readRecord(root, f.replace(/\.md$/, ''))?.status ?? ''))
    .map((f) => readFileSync(join(dir, f), 'utf8')).join('\n') : '';
  return commands.filter((c) => !new RegExp(`onecrew ${c}\\b|\`${c}(?:[\\s\`]|$)`, 'm').test(text));
}

/** The repository files a record names as its proof: code spans that are a path under src, test, apps, bin, scripts or tools. */
export function recordPaths(text: string): string[] {
  const spans = [...text.matchAll(/`((?:src|test|apps|bin|scripts|tools)\/[^`\s]+)`/g)].map((m) => m[1]!);
  return [...new Set(spans)];
}

/**
 * The records a change owes an update: each capability record that names a changed file (or a folder holding one) and
 * is not itself in the change. A generated record is rebuilt by its generator, so it owes nothing here.
 */
export function recordsOwed(root: string, files: string[]): { record: string; paths: string[] }[] {
  const dir = join(root, '.docs', 'features');
  if (!existsSync(dir)) return [];
  const owed: { record: string; paths: string[] }[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && !x.startsWith('_') && x !== 'README.md').sort()) {
    const record = f.replace(/\.md$/, '');
    if (files.includes(`.docs/features/${f}`)) continue;
    if (/generated/i.test(readRecord(root, record)?.status ?? '')) continue;
    const named = recordPaths(readFileSync(join(dir, f), 'utf8'));
    const hit = files.filter((c) => named.some((p) => (p.endsWith('/') ? c.startsWith(p) : c === p)));
    if (hit.length) owed.push({ record, paths: hit });
  }
  return owed;
}

export function docsCommand(args: string[], root: string, out: (t: string) => void, commands: string[] = []): number {
  const [group = '', verb = '', ...rest] = args;
  const flags = new Set(rest.filter((a) => a.startsWith('--')));
  const name = rest.find((a) => !a.startsWith('--')) ?? '';
  const statusFlag = rest[rest.indexOf('--status') + 1];
  if (group !== 'feature') { out(DOCS_HELP); return 2; }

  if (verb === 'new') {
    if (!slug(name)) { out('usage: onecrew docs feature new <name>   a short kebab name, such as agent-runs'); return 2; }
    if (existsSync(recordFile(root, name))) { out(`.docs/features/${name}.md exists already: onecrew docs feature update ${name}`); return 1; }
    mkdirSync(dirname(recordFile(root, name)), { recursive: true });
    writeFileSync(recordFile(root, name), RECORD(name));
    out(`created .docs/features/${name}.md, reviewed today. Write What works with the proof of each line, and Not built with what is honestly missing.`);
    if (flags.has('--page')) {
      if (existsSync(pageFile(root, name))) out(`${relative(root, pageFile(root, name)).replaceAll('\\', '/')} exists already; left alone.`);
      else {
        mkdirSync(dirname(pageFile(root, name)), { recursive: true });
        writeFileSync(pageFile(root, name), PAGE(name));
        out(`created the public page stub ${relative(root, pageFile(root, name)).replaceAll('\\', '/')}; the site build renders it and links it to the record.`);
      }
    }
    return 0;
  }

  if (verb === 'update') {
    if (!slug(name)) { out('usage: onecrew docs feature update <name> [--status "text"]'); return 2; }
    const file = recordFile(root, name);
    if (!existsSync(file)) { out(`no record .docs/features/${name}.md; start one: onecrew docs feature new ${name}`); return 1; }
    const text = readFileSync(file, 'utf8');
    const row = /^(\|\s*[^|]+\|\s*)([^|]+)(\|\s*\d{4}-\d{2}-\d{2}\s*\|)/m.exec(text);
    if (!row) { out(`${name}'s record has no owner table to update; write it in the file's form.`); return 1; }
    const status = statusFlag?.trim() || row[2]!.trim();
    const updated = text.replace(row[0], `${row[1]}${status}${row[3]!.replace(/\d{4}-\d{2}-\d{2}/, today())}`);
    writeFileSync(file, updated);
    out(`${name}: status "${status}", reviewed today.`);
    return 0;
  }

  if (verb === 'list') {
    const dir = join(root, '.docs', 'features');
    const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('_') && f !== 'README.md').map((f) => f.replace(/\.md$/, '')) : [];
    if (!names.length) { out('no capability records yet: onecrew docs feature new <name>'); return 0; }
    const age = (d: string): string => `${Math.floor((Date.now() - Date.parse(d)) / 86_400_000)} days`;
    for (const n of names.sort()) {
      const r = readRecord(root, n);
      out(`${n.padEnd(20)} ${r ? `${r.status.padEnd(12)} reviewed ${r.reviewed} (${age(r.reviewed)})` : 'NO OWNER TABLE; onecrew docs feature update cannot stamp it'}`);
    }
    if (flags.has('--missing')) {
      const pages = websitePages(root);
      const missing = existsSync(pages) ? readdirSync(pages).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).filter((p) => {
        if (names.includes(p)) return false;
        const head = readFileSync(join(pages, `${p}.md`), 'utf8').split('\n').slice(0, 8).join('\n');
        return /status:\s*(built|verified)/.test(head);
      }) : [];
      out(missing.length ? `public pages of built capabilities without a record: ${missing.join(', ')}` : 'every built public page has a record');
      // A report, not a check: the backlog is listed honestly and nothing fails for history.
      if (commands.length) {
        const bare = unrecordedCommands(root, commands);
        out(bare.length ? `commands the help names that no record mentions (${bare.length} of ${commands.length}): ${bare.join(', ')}` : `every command the help names is in a record (${commands.length})`);
      }
    }
    return 0;
  }

  out(DOCS_HELP);
  return 2;
}
