/**
 * The rule documents under `.claude/rules/` as rules, not only as files: when each one loads (always, or when a file its
 * `paths:` names is read), and what is wrong with it. `governance list`, `validate` and `test` read them beside the
 * settings files, so a rule that loads for nothing, says nothing about how it is enforced, or repeats another rule is
 * named with its file and line.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { globToRegExp } from './checks.ts';
import { git } from './git.ts';
import { instructionFiles } from './instructions.ts';
import { projectLayers } from './layers.ts';
import { findSecrets } from './secrets.ts';
import type { Problem } from './governance.ts';

export interface RuleDocument {
  /** Relative to the repository, forward slashes. */
  path: string;
  /** The folder whose `.claude/rules` holds it; empty for the repository. */
  scope: string;
  title?: string;
  /** `always`, or the globs of its `paths:` front matter, relative to its scope. */
  loads: 'always' | string[];
  /** Written by onecrew on every install, so it is not the person's to fix. */
  generated: boolean;
}

const GENERATED = /^<!-- onecrew: generated/;
/** Front matter stays first, so a generated marker may follow it. */
const FRONT = /^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/;
/** A line long enough to be a rule of its own, as the pointer check reads it. */
const RULE_LINE = 60;
const sentence = (line: string): string => line.trim().replace(/^(?:[-*]|\d+\.)\s+/, '');

/** The `paths:` globs of a front matter block; undefined when the document has no `paths:` key. */
export function frontPaths(text: string): string[] | undefined {
  const front = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text)?.[1];
  if (front === undefined || !/^paths:/m.test(front)) return undefined;
  const inline = /^paths:\s*\[(.*)\]\s*$/m.exec(front);
  const unquote = (s: string): string => s.trim().replace(/^["']|["']$/g, '');
  if (inline) return inline[1]!.split(',').map(unquote).filter(Boolean);
  const after = front.slice(front.search(/^paths:/m)).split(/\r?\n/).slice(1);
  const items: string[] = [];
  for (const l of after) {
    const m = /^\s+-\s+(.+)$/.exec(l);
    if (!m) break;
    items.push(unquote(m[1]!));
  }
  return items.filter(Boolean);
}

function read(root: string, path: string, scope: string, title?: string): RuleDocument & { text: string } {
  const text = readFileSync(join(root, path), 'utf8');
  return { path, scope, ...(title ? { title } : {}), loads: frontPaths(text) ?? 'always', generated: GENERATED.test(text.replace(FRONT, '')), text };
}

/** The rule documents that apply to `scope`: the repository's and each folder's between it and `scope`. */
export function ruleDocuments(root: string, scope = ''): RuleDocument[] {
  return instructionFiles(root, scope).filter((f) => f.kind === 'rule file').map((f) => {
    const { text: _text, ...doc } = read(root, f.path, f.scope, f.title);
    return doc;
  });
}

/** Every rule document in the repository: the root's and each project's with its own settings file. */
function everyDocument(root: string): (RuleDocument & { text: string })[] {
  const seen = new Map<string, RuleDocument & { text: string }>();
  for (const s of ['', ...projectLayers(root).map((l) => l.dir)]) {
    for (const f of instructionFiles(root, s)) if (f.kind === 'rule file' && !seen.has(f.path)) seen.set(f.path, read(root, f.path, f.scope, f.title));
  }
  return [...seen.values()];
}

const within = (scope: string, path: string): string | undefined => (!scope ? path : path.startsWith(`${scope}/`) ? path.slice(scope.length + 1) : undefined);

/** The rule documents that load when an agent reads `path`, because a glob of their `paths:` matches it. */
export function loadedBy(root: string, path: string): RuleDocument[] {
  const rel = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return ruleDocuments(root, rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '').filter((d) => {
    const inner = within(d.scope, rel);
    return d.loads !== 'always' && inner !== undefined && d.loads.some((g) => globToRegExp(g).test(inner));
  });
}

/** Everything wrong in the rule documents, each with its file and line. */
export function ruleDocumentProblems(root: string): Problem[] {
  const out: Problem[] = [];
  const docs = everyDocument(root).filter((d) => !d.generated);
  let files: string[] | undefined;
  const repoFiles = (): string[] => (files ??= git(root, ['-c', 'core.quotepath=false', 'ls-files', '-co', '--exclude-standard']).split(/\r?\n/).filter(Boolean));
  const owner = new Map<string, string>();
  for (const d of docs) {
    const lines = d.text.split(/\r?\n/);
    const add = (line: number, rule: string, message: string): void => { out.push({ file: join(root, d.path), line, rule, message, fixable: false }); };
    const at = (needle: RegExp): number => Math.max(1, lines.findIndex((l) => needle.test(l)) + 1);
    if (!lines.some((l) => /^#\s+\S/.test(l))) add(1, 'rule-title', 'has no title: start the rule with a "# " heading that names it');
    if (!/Enforced by|UNENFORCED/.test(d.text)) add(lines.length, 'rule-enforcement', 'says nothing about enforcement: end it with "Enforced by: `<check>`" or mark it `UNENFORCED`');
    if (d.loads !== 'always') {
      if (!d.loads.length) add(at(/^paths:/), 'rule-paths', 'has a paths: key with no globs, so it never loads');
      for (const g of d.loads) {
        const re = globToRegExp(g);
        if (!repoFiles().some((f) => { const inner = within(d.scope, f); return inner !== undefined && re.test(inner); })) {
          add(at(new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))), 'rule-paths', `paths: '${g}' matches no file in the repository, so the rule never loads for it`);
        }
      }
    }
    lines.forEach((l, i) => {
      const secrets = findSecrets(l);
      if (secrets.length) add(i + 1, 'rule-secret', `looks like a secret (${secrets.join(', ')}); secrets never go in a rule`);
      const s = sentence(l);
      if (s.length < RULE_LINE || /^[#|<>-]/.test(s)) return;
      const first = owner.get(s);
      if (first && first !== d.path) add(i + 1, 'rule-duplicate', `repeats a line of ${first}; keep the rule in one file and name that file here`);
      else if (!first) owner.set(s, d.path);
    });
  }
  return out;
}
