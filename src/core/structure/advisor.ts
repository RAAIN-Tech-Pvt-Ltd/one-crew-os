/**
 * Which application architecture fits, and what is already there. A recommendation is one named pattern with the test
 * for it, the trade-off and the rejected alternatives, and is saved as a decision record. For an existing codebase the
 * code is described first and never contradicted. Nothing is migrated or enforced.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildGraph, findCycles } from '../architect.ts';
import { classifyRepository } from './classify.ts';

export type Pattern = 'monolith' | 'modular-monolith' | 'microservices' | 'clean-hexagonal' | 'ddd' | 'screaming';
export interface Answers { team: 'solo' | 'small' | 'large'; domain: 'simple' | 'rich'; deploy: 'together' | 'independent'; features: 'few' | 'many'; existing: boolean }
export interface Found { pattern: Pattern | 'unclear'; files: number; imports: number; cycles: number; evidence: string[] }
export interface Advice { pattern: Pattern; why: string; test: string; tradeoff: string; rejected: string[]; found?: Found; contradiction?: string }

export const QUESTIONS: { key: keyof Omit<Answers, 'existing'>; q: string; options: string[] }[] = [
  { key: 'team', q: 'How big is the team that will work on this code?', options: ['solo', 'small', 'large'] },
  { key: 'domain', q: 'Does the domain have rich business rules worth keeping apart from frameworks and I/O?', options: ['simple', 'rich'] },
  { key: 'deploy', q: 'Must parts deploy and scale independently of each other?', options: ['together', 'independent'] },
  { key: 'features', q: 'Will it grow many separate features or capabilities?', options: ['few', 'many'] },
];

const LIBRARY: Record<Pattern, { name: string; test: string; tradeoff: string }> = {
  monolith: { name: 'Monolith', test: 'one deployable, one small team, rules simple enough to read in one sitting', tradeoff: 'fastest to build and run; without discipline everything may import everything as it grows' },
  'modular-monolith': { name: 'Modular monolith', test: 'one deployable with several areas that change for different reasons and are worked on by different people', tradeoff: 'keeps one deployment and one database, with explicit module boundaries; needs the boundaries to be kept by review or tooling' },
  microservices: { name: 'Microservices', test: 'parts that really must deploy, scale or fail independently, and a team able to run many services', tradeoff: 'independent scaling and ownership; costs a network between every part, distributed failures and operating many deployments' },
  'clean-hexagonal': { name: 'Clean / hexagonal', test: 'business rules that must outlive frameworks, databases and delivery channels, with the dependency rule: code depends inward on the domain, never outward', tradeoff: 'rules are testable without I/O; costs extra layers and mapping code for small domains' },
  ddd: { name: 'Domain-driven design', test: 'a rich domain with its own language, where the model (entities, value objects, bounded contexts) is the hard part, not the plumbing', tradeoff: 'the model matches the business and contexts stay apart; costs modelling time and domain expertise, and is heavy for a thin CRUD app' },
  screaming: { name: 'Screaming architecture', test: 'top-level folders that name what the product does (features) instead of what framework it uses', tradeoff: 'a newcomer sees the product, not the framework; features can still be coupled unless boundaries are kept' },
};

export const patternName = (p: Pattern): string => LIBRARY[p].name;

/** What the code looks like today, from folders and the import graph. */
export function describeCurrent(root: string): Found {
  const g = buildGraph(root);
  const cycles = findCycles(g).length;
  const ev: string[] = [];
  const dirs = (base: string): string[] => { try { return readdirSync(join(root, base), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
  const src = dirs('src');
  const has = (...names: string[]) => names.filter((n) => src.includes(n));
  const layered = has('domain', 'application', 'infrastructure', 'adapters', 'ports', 'usecases');
  const verdict = (pattern: Found['pattern']): Found => ({ pattern, files: g.files.length, imports: g.edges.length, cycles, evidence: ev });
  const services = classifyRepository(root).filter((v) => /^services\//.test(v.path) && v.kind === 'app');
  if (services.length >= 2) { ev.push(`${services.length} independently deployable folders under services/ (${services.map((s) => s.path).join(', ')})`); return verdict('microservices'); }
  if (layered.length >= 3 && layered.includes('domain')) {
    ev.push(`layer folders under src/: ${layered.join(', ')}`);
    return verdict(layered.includes('ports') || layered.includes('adapters') ? 'clean-hexagonal' : 'ddd');
  }
  const modules = dirs('src/modules').length ? dirs('src/modules') : dirs('src/features');
  if (modules.length >= 2) {
    ev.push(`${modules.length} folders under src/${dirs('src/modules').length ? 'modules' : 'features'}/ (${modules.slice(0, 4).join(', ')})`);
    return verdict(dirs('src/features').length ? 'screaming' : 'modular-monolith');
  }
  if (src.length >= 3) { ev.push(`${src.length} areas under src/ (${src.slice(0, 5).join(', ')}) with no layer or module convention`); return verdict('unclear'); }
  if (g.files.length > 0) { ev.push(`${g.files.length} files in a flat structure`); return verdict('monolith'); }
  return verdict('unclear');
}

export function recommend(a: Answers, found?: Found): Advice {
  const pick = (p: Pattern, why: string, rejected: string[]): Advice => ({ pattern: p, why, test: LIBRARY[p].test, tradeoff: LIBRARY[p].tradeoff, rejected });
  let advice: Advice;
  if (a.deploy === 'independent' && a.team !== 'solo') advice = pick('microservices', 'parts must deploy and scale independently and the team can run several services', ['monolith: cannot scale parts apart', 'modular monolith: a good first step if the boundaries are still unclear']);
  else if (a.domain === 'rich') advice = a.team === 'solo'
    ? pick('clean-hexagonal', 'the business rules are rich, and a solo team gets most of the value from isolating them with the dependency rule, without the modelling overhead of full DDD', ['ddd: contexts and language need domain experts you do not have yet', 'monolith: rules would tangle with the framework'])
    : pick('ddd', 'the domain is rich and several people will share one model, so its language and boundaries are worth writing down', ['clean-hexagonal: isolates rules but gives no way to split a large model into contexts', 'microservices: no independent deployment need was stated']);
  else if (a.features === 'many' || a.team !== 'solo') advice = a.team !== 'solo' && a.features === 'few'
    ? pick('modular-monolith', 'several people work in one deployable codebase, so explicit module boundaries save collisions', ['monolith: fine today, hard to keep apart as people join', 'microservices: no independent deployment need'])
    : pick('screaming', 'the product will grow many separate features, so folders named for what it does keep a newcomer oriented', ['monolith: folders by framework hide the product', 'modular-monolith: the same idea with more ceremony than a few features need']);
  else advice = pick('monolith', 'one person, simple rules, one deployable: any more structure is cost without benefit', ['modular-monolith: boundaries nobody else needs yet', 'clean-hexagonal: layers for rules that are not rich', 'microservices: a network between parts of a program one person runs']);
  if (found && found.pattern !== 'unclear' && found.pattern !== advice.pattern) {
    const cost = `the code already follows ${LIBRARY[found.pattern].name} (${found.evidence.join('; ')}), and moving to ${LIBRARY[advice.pattern].name} would be a migration`;
    return { ...pick(found.pattern, `${cost}; keep what is running and make its boundaries explicit instead`, [`${LIBRARY[advice.pattern].name}: what the answers alone would suggest, but ${cost}`]), found, contradiction: `answers alone point to ${LIBRARY[advice.pattern].name}; ${cost}` };
  }
  return found ? { ...advice, found } : advice;
}

export function renderAdvice(a: Advice): string[] {
  return [
    ...(a.found ? [`What is there now: ${a.found.files} files, ${a.found.imports} imports, ${a.found.cycles} import cycle(s); ${a.found.pattern === 'unclear' ? 'no clear pattern' : `looks like ${LIBRARY[a.found.pattern].name}`} (${a.found.evidence.join('; ') || 'no signals'})`] : []),
    `Recommended: ${LIBRARY[a.pattern].name}`,
    `Why: ${a.why}`,
    `Test for it: ${a.test}`,
    `Trade-off: ${a.tradeoff}`,
    ...a.rejected.map((r) => `Rejected: ${r}`),
    ...(a.contradiction ? [`Note: ${a.contradiction}`] : []),
  ];
}

/** The decision record, as the next numbered ADR in the repository's own ADR folder. */
export function saveAdvice(root: string, a: Advice, answers: Answers, today = new Date().toISOString().slice(0, 10)): string {
  const folder = existsSync(join(root, '.docs', 'adr')) ? join(root, '.docs', 'adr') : existsSync(join(root, 'docs', 'adr')) ? join(root, 'docs', 'adr') : join(root, '.docs', 'adr');
  mkdirSync(folder, { recursive: true });
  const next = Math.max(-1, ...readdirSync(folder).map((f) => Number(/^(\d{4})-/.exec(f)?.[1] ?? -1))) + 1;
  const file = join(folder, `${String(next).padStart(4, '0')}-application-architecture-${a.pattern}.md`);
  writeFileSync(file, `# ${String(next).padStart(4, '0')}: Application architecture: ${LIBRARY[a.pattern].name}

**Status:** Proposed · **Date:** ${today}

## Context

Answers: team ${answers.team}, domain ${answers.domain}, deployment ${answers.deploy}, features ${answers.features}, ${answers.existing ? 'existing code' : 'new project'}.
${a.found ? `Found in the code: ${a.found.evidence.join('; ') || 'no signals'} (${a.found.files} files, ${a.found.cycles} import cycle(s)).` : ''}

## Decision

${LIBRARY[a.pattern].name}. ${a.why}.

Test for it: ${a.test}.

Trade-off: ${a.tradeoff}.

## Alternatives rejected

${a.rejected.map((r) => `- ${r}`).join('\n')}

Nothing was migrated or enforced; a person or a separately approved task does any move.
`);
  return file;
}

const SCAFFOLD: Record<Pattern, { dirs: Record<string, string> }> = {
  monolith: { dirs: { 'src': 'The whole program. Split it only when two parts start to change for different reasons.' } },
  'modular-monolith': { dirs: { 'src/modules/example': 'One module: its code and its public entry (index.ts). Other modules import only the entry, never its internals.', 'src/shared': 'Code every module may use. Keep it small; it must not import a module.' } },
  microservices: { dirs: { 'services/example': 'One independently deployable service with its own manifest, Dockerfile and data.', 'contracts': 'The schemas and API definitions services agree on. A service talks to another only through them.' } },
  'clean-hexagonal': { dirs: { 'src/domain': 'Business rules. Imports nothing from the other folders.', 'src/application': 'Use cases. Imports the domain and the ports.', 'src/ports': 'Interfaces the application needs (storage, mail, clock).', 'src/adapters': 'Implementations of the ports: databases, HTTP, queues. Depends inward only.' } },
  ddd: { dirs: { 'src/domain/example': 'One bounded context: its entities, value objects and domain services, in the language of the business.', 'src/application': 'Use cases that orchestrate the domain.', 'src/infrastructure': 'Persistence, messaging and frameworks. The domain never imports it.' } },
  screaming: { dirs: { 'src/features/example': 'One feature with everything it needs. The folder name says what the product does.', 'src/shared': 'Code more than one feature uses.' } },
};

/** Creates the pattern's starting folders and a docs map; an existing file or folder is never changed. */
export function scaffold(root: string, pattern: Pattern, project = 'project'): { created: string[]; skipped: string[] } {
  const created: string[] = []; const skipped: string[] = [];
  const put = (rel: string, body: string) => {
    const p = join(root, rel);
    if (existsSync(p)) { skipped.push(rel); return; }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
    created.push(rel);
  };
  for (const [dir, rule] of Object.entries(SCAFFOLD[pattern].dirs)) put(`${dir}/README.md`, `# ${dir}\n\n${rule}\n`);
  put('CLAUDE.md', `# CLAUDE.md: ${project}\n\nThe map for a coding agent. Architecture: ${LIBRARY[pattern].name} (${LIBRARY[pattern].test}).\n\n| What | Where |\n| --- | --- |\n${Object.keys(SCAFFOLD[pattern].dirs).map((d) => `| ${SCAFFOLD[pattern].dirs[d]!.split('.')[0]} | \`${d}/\` |`).join('\n')}\n| Decisions | \`.docs/adr/\` and \`.docs/decision-log.md\` |\n| Feature docs | \`.docs/features/\` |\n`);
  put('.docs/decision-log.md', '# Decision Log\n\nSettled choices, newest first. One line each: date, the decision, and the record that holds the reasoning.\n\n| Date | Decision | Record |\n| --- | --- | --- |\n');
  put('.docs/features/README.md', '# Features\n\nOne file per capability: what works with its proof, and what is honestly not built.\n');
  return { created, skipped };
}

export const readExisting = (root: string): boolean => buildGraph(root).files.length >= 5;
