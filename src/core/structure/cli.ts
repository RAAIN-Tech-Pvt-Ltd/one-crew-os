/** `onecrew structure`: what each folder of this repository is, with the evidence; nothing is moved or renamed. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { QUESTIONS, describeCurrent, patternName, readExisting, recommend, renderAdvice, saveAdvice, scaffold } from './advisor.ts';
import type { Answers } from './advisor.ts';
import { KINDS, classifyRepository, recommendPlace } from './classify.ts';
import type { Kind, Verdict } from './classify.ts';

export const STRUCTURE_HELP = `onecrew structure [--json]   what each folder is (app, package, supporting, tooling, tests, infra, docs), with the evidence
onecrew structure record [--set path=kind,...] [--yes]   save the classification to .onecrew/structure.json after you confirm it, with any corrections
onecrew structure new <kind> <name>   where a new project of that kind goes in this repository`;

const KIND_NAMES = Object.keys(KINDS) as Kind[];
export const structureFile = (root: string): string => join(root, '.onecrew', 'structure.json');

export function render(verdicts: Verdict[]): string[] {
  if (!verdicts.length) return ['no folders to classify here'];
  const width = Math.max(...verdicts.map((v) => v.path.length)) + 2;
  return verdicts.flatMap((v) => [`${v.path.padEnd(width)}${v.kind.padEnd(11)}${KINDS[v.kind]}`, ...v.evidence.map((e) => `${' '.repeat(width + 2)}because ${e}`)]);
}

/** Applies corrections such as `studio/x=app`; an unknown folder or kind is an error, never a silent skip. */
export function correct(verdicts: Verdict[], spec: string): Verdict[] {
  const fixes = new Map(spec.split(',').filter(Boolean).map((p) => p.split('=') as [string, string]));
  for (const [path, kind] of fixes) {
    if (!verdicts.some((v) => v.path === path)) throw new Error(`no folder '${path}' in the classification (it has: ${verdicts.map((v) => v.path).join(', ')})`);
    if (!KIND_NAMES.includes(kind as Kind)) throw new Error(`'${kind}' is not a kind; use one of: ${KIND_NAMES.join(', ')}`);
  }
  return verdicts.map((v) => (fixes.has(v.path) ? { ...v, kind: fixes.get(v.path) as Kind, evidence: [...v.evidence, 'set by the person'] } : v));
}

export function structureCommand(args: string[], root: string, out: (t: string) => void): number {
  const [sub = '', ...rest] = args;
  const flag = (n: string): string | undefined => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
  const verdicts = classifyRepository(root);
  if (sub === '' || sub === '--json') {
    if (sub === '--json') out(JSON.stringify(verdicts, null, 2));
    else { for (const l of render(verdicts)) out(l); out('Nothing is moved or renamed. Save this with: onecrew structure record (add --set path=kind to correct a folder)'); }
    return 0;
  }
  if (sub === 'record') {
    let result: Verdict[];
    try { result = correct(verdicts, flag('--set') ?? ''); } catch (err) { out((err as Error).message); return 2; }
    for (const l of render(result)) out(l);
    if (!rest.includes('--yes')) { out('Not saved: this is what would be recorded. Run it again with --yes to confirm.'); return 1; }
    mkdirSync(join(root, '.onecrew'), { recursive: true });
    writeFileSync(structureFile(root), JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), folders: result }, null, 2) + '\n');
    out(`saved to ${structureFile(root)}`);
    return 0;
  }
  if (sub === 'new') {
    const [kind = '', name = ''] = rest;
    if (!KIND_NAMES.includes(kind as Kind) || !name) { out(`usage: onecrew structure new <${KIND_NAMES.join('|')}> <name>`); return 2; }
    const place = recommendPlace(verdicts, kind as Kind, name);
    out(`${place.path}: ${place.why}. Nothing was created.`);
    return 0;
  }
  out(STRUCTURE_HELP);
  return 2;
}

export const hasRecord = (root: string): boolean => existsSync(structureFile(root));

/** What `init` does for an existing repository: show the classification, and record it only when the person says yes. */
export async function offerStructure(root: string, out: (t: string) => void, ask: ((q: string) => Promise<string>) | null): Promise<boolean> {
  const verdicts = classifyRepository(root);
  if (!verdicts.length) return false;
  out('What each folder looks like (by what is in it, not its name):');
  for (const l of render(verdicts)) out(`  ${l}`);
  if (!ask) { out('Nothing recorded. To keep this: onecrew structure record --yes (add --set path=kind to correct one).'); return false; }
  const answer = (await ask('Record this classification? y = yes, Enter = no (correct a folder later with: onecrew structure record --set path=kind --yes) ')).trim().toLowerCase();
  if (!/^y(es)?$/.test(answer)) { out('Nothing recorded.'); return false; }
  structureCommand(['record', '--yes'], root, out);
  return true;
}

export const ADVISE_HELP = `onecrew advise [--team solo|small|large] [--domain simple|rich] [--deploy together|independent] [--features few|many] [--new|--existing]
    recommend one application architecture with the reasoning; the code found is described first. Add --save to keep it as a decision record,
    --scaffold --yes to create the pattern's starting folders and docs (an existing file is never changed). Nothing is migrated or enforced.`;

export async function adviseCommand(args: string[], root: string, out: (t: string) => void, ask: ((q: string) => Promise<string>) | null = null): Promise<number> {
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const existing = args.includes('--existing') ? true : args.includes('--new') ? false : readExisting(root);
  const answers: Partial<Answers> = { existing };
  for (const q of QUESTIONS) {
    let v = flag(`--${q.key}`);
    if (!v && ask) v = (await ask(`${q.q} (${q.options.join(' / ')}) `)).trim().toLowerCase();
    if (!v || !q.options.includes(v)) { out(`${q.q} Answer with --${q.key} ${q.options.join('|')}`); return 2; }
    (answers as Record<string, unknown>)[q.key] = v;
  }
  const a = answers as Answers;
  const found = existing ? describeCurrent(root) : undefined;
  const advice = recommend(a, found);
  for (const l of renderAdvice(advice)) out(l);
  if (args.includes('--save')) out(`saved: ${saveAdvice(root, advice, a)}`);
  if (args.includes('--scaffold')) {
    if (existing) { out('Not scaffolded: this is existing code; the advice describes it and nothing is created over it.'); return 0; }
    if (!args.includes('--yes')) { out(`Would create the ${patternName(advice.pattern)} starting folders and docs. Run again with --yes to confirm.`); return 1; }
    const r = scaffold(root, advice.pattern);
    out(`created: ${r.created.join(', ') || 'nothing'}${r.skipped.length ? `; left alone (already there): ${r.skipped.join(', ')}` : ''}`);
  } else if (!args.includes('--save')) out('Nothing was changed. --save keeps this as a decision record.');
  return 0;
}
