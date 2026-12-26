/** The words of `onecrew governance list|show|validate|test|add|fix|files|instruction|sync`. The bare `governance` stays the integrity check. */
import { resolve, sep } from 'node:path';
import { findStandardsRoot } from './checks.ts';
import { apply, diff, list, planAdd, planFix, show, test, validate, type Change } from './governance.ts';
import { loadedBy, ruleDocuments } from './rule-documents.ts';
import { applySync, planSync, serviceFolder } from './company-rules.ts';
import { applyText, instructionFiles, planInstructionAdd, planInstructionRemove, textDiff } from './instructions.ts';
import { companyHome } from '../company/home.ts';

export const GOVERNANCE_WORDS = ['list', 'show', 'validate', 'test', 'add', 'fix', 'files', 'instruction', 'sync'];

/** A path as printed: forward slashes on every system, so the output reads and matches the same everywhere. */
const shown = (f: string): string => f.split(sep).join('/');

export interface GovIO { out: (t: string) => void; json: boolean; cwd: string }

function take(args: string[]): { pos: string[]; scope: string; service: string; company: string; apply: boolean } {
  const pos: string[] = [];
  let scope = '';
  let service = '';
  let company = '';
  let doApply = false;
  const value = (i: number, flag: string, what: string): string => { const v = args[i]; if (v === undefined) throw new Error(`${flag} needs ${what}`); return v; };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--scope') scope = value(++i, a, 'a folder');
    else if (a === '--service') service = value(++i, a, 'a service name');
    else if (a === '--company') company = value(++i, a, 'the company repository\'s folder');
    else if (a === '--apply') doApply = true;
    else if (a.startsWith('--')) throw new Error(`unknown flag ${a}`);
    else pos.push(a);
  }
  if (scope && service) throw new Error('give --scope or --service, not both');
  return { pos, scope, service, company, apply: doApply };
}

function change(io: GovIO, changes: Change[], doApply: boolean): number {
  if (!changes.length) { io.out(io.json ? '[]' : 'nothing to change'); return 0; }
  for (const c of changes) {
    io.out(io.json ? JSON.stringify({ file: shown(c.file), summary: c.summary, applied: doApply }) : [...c.summary.map((s) => `${doApply ? 'changed' : 'would change'}: ${s}`), ...diff(c)].join('\n'));
    if (doApply) apply(c);
  }
  if (!doApply && !io.json) io.out('dry run: nothing written. Add --apply to write it.');
  return 0;
}

export function governanceCommand(sub: string, args: string[], io: GovIO): number {
  const root = findStandardsRoot(io.cwd);
  if (!root) { io.out('the standards kit is not installed here; run: onecrew standards install'); return 1; }
  let a: ReturnType<typeof take>;
  try { a = take(args); } catch (e) { io.out((e as Error).message); return 2; }
  try {
    // A service is a folder, so its rules are that folder's project layer (ADR 0015).
    if (a.service) a.scope = serviceFolder(root, a.service);
    if (sub === 'sync') {
      const plan = planSync(a.company ? resolve(io.cwd, a.company) : companyHome(root), root);
      if (io.json) io.out(JSON.stringify({ repo: plan.repo ?? null, scopes: plan.scopes, changes: plan.changes.map((c) => ({ file: shown(c.file), summary: c.summary })), problems: plan.problems, applied: a.apply && !plan.problems.length }, null, 2));
      else {
        const lines = [`company rules for ${plan.repo ?? 'this repository'}, from ${plan.scopes.join(', ') || 'no scope'}`];
        for (const p of plan.problems) lines.push(`problem: ${p}`);
        for (const c of plan.changes) lines.push(`${a.apply && !plan.problems.length ? 'done' : 'would'}: ${c.summary}`);
        if (!plan.changes.length && !plan.problems.length) lines.push('already in sync: nothing to change');
        if (plan.problems.length) lines.push('nothing written: fix the problems first');
        else if (!a.apply && plan.changes.length) lines.push('dry run: nothing written. Add --apply to write it.');
        io.out(lines.join('\n'));
      }
      if (plan.problems.length) return 1;
      if (a.apply) applySync(plan);
      return 0;
    }
    if (sub === 'list') {
      const rs = list(root, a.scope);
      const docs = ruleDocuments(root, a.scope);
      if (io.json) { io.out(JSON.stringify(rs, null, 2)); return 0; }
      const lines = rs.map((r) => `${r.id.padEnd(48)} ${r.company ? `company rule (${r.company.join(', ')})` : r.scope || 'repository'}`);
      if (docs.length) lines.push('', 'rule documents:', ...docs.map((d) => `${d.path.padEnd(48)} ${d.loads === 'always' ? 'always loaded' : `loads with ${d.loads.join(', ')}`}`));
      io.out(lines.join('\n') || 'no rules');
      return 0;
    }
    if (sub === 'show') {
      const r = a.pos[0] ? show(root, a.pos[0], a.scope) : undefined;
      if (!r) { io.out(`no rule '${a.pos[0] ?? ''}' in this scope; governance list names them`); return 1; }
      io.out(io.json ? JSON.stringify(r, null, 2) : [`${r.id}`, `kind: ${r.kind}`, `value: ${r.value}`, `from: ${shown(r.file)}`, ...(r.why ? [`why: ${r.why}`] : []), ...(r.instead ? [`instead: ${r.instead}`] : [])].join('\n'));
      return 0;
    }
    if (sub === 'validate') {
      const ps = validate(root);
      io.out(io.json ? JSON.stringify(ps, null, 2) : ps.map((p) => `${shown(p.file)}:${p.line}  ${p.rule}  ${p.message}${p.fixable ? '  (fixable)' : ''}`).join('\n') || 'all rule files are valid');
      return ps.length ? 1 : 0;
    }
    if (sub === 'test') {
      if (!a.pos[0]) { io.out('usage: governance test <path>'); return 2; }
      const hits = test(root, a.pos[0]);
      const loads = loadedBy(root, a.pos[0]);
      if (io.json) io.out(JSON.stringify(hits, null, 2));
      else io.out([...(hits.length ? hits.map((r) => `${a.pos[0]} is protected by ${r.id} (${shown(r.file)}): ${r.why}. ${r.instead}`) : [`no rule protects ${a.pos[0]}`]),
        ...loads.map((d) => `reading ${a.pos[0]} loads ${d.path}${d.title ? ` (${d.title})` : ''}`)].join('\n'));
      // The exit code answers "is it protected"; a rule document that loads for it protects nothing.
      return hits.length ? 1 : 0;
    }
    if (sub === 'add') {
      const [kind, ...value] = a.pos;
      if (!kind) { io.out('usage: governance add protect <glob> "<why>" "<instead>" | commit-line <text> | term <word> | no-signatures [--scope <folder> | --service <name>] [--apply]'); return 2; }
      const c = planAdd(root, kind, value, a.scope);
      return change(io, c ? [c] : [], a.apply);
    }
    if (sub === 'fix') return change(io, planFix(root), a.apply);
    if (sub === 'files') {
      const fs = instructionFiles(root, a.scope);
      io.out(io.json ? JSON.stringify(fs, null, 2) : fs.map((f) => `${f.path.padEnd(44)} ${f.kind.padEnd(12)} ${String(f.lines).padStart(4)} lines${f.title ? `  ${f.title}` : ''}`).join('\n') || 'no instruction files');
      return 0;
    }
    if (sub === 'instruction') {
      const [op, file, line] = a.pos;
      if ((op !== 'add' && op !== 'remove') || !file || !line) { io.out('usage: governance instruction add|remove <CLAUDE.md|.claude/rules/<name>.md> "<line>" [--apply]'); return 2; }
      const c = op === 'add' ? planInstructionAdd(root, file, line) : planInstructionRemove(root, file, line);
      if (io.json) io.out(JSON.stringify({ file: shown(c.file), summary: [c.summary], applied: a.apply }));
      else io.out([`${a.apply ? 'changed' : 'would change'}: ${c.summary}`, ...textDiff(c), ...(a.apply ? [] : ['dry run: nothing written. Add --apply to write it.'])].join('\n'));
      if (a.apply) applyText(c);
      return 0;
    }
  } catch (e) { io.out((e as Error).message); return 1; }
  io.out(`unknown governance command '${sub}'`);
  return 2;
}
