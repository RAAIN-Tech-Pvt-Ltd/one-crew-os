import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUILT_IN } from '../src/core/roles/builtin.ts';
import { loadPacks, type Pack } from '../src/core/roles/pack.ts';
import { routingRegressions, runScenario, TARGET, type RoutingScore, type Scenario } from '../src/core/roles/routing-evals.ts';

// Where findings go, measured on three teams (ADR 0014, issue 277).

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const SCENARIOS = JSON.parse(fixture('role-routing-scenarios.json')) as Scenario[];
const BASELINE = JSON.parse(fixture('role-routing-baseline.json')) as Record<string, RoutingScore>;
const builtIns = (): Pack[] => loadPacks(mkdtempSync(join(tmpdir(), 'crew-route-root-')), mkdtempSync(join(tmpdir(), 'crew-route-home-')), BUILT_IN).packs;
const scores = (packs: readonly Pack[]): Record<string, RoutingScore> => Object.fromEntries(SCENARIOS.map((sc) => [sc.name, runScenario(sc, packs)]));

test('three teams route their findings to the right roles, and few reach a person', (t) => {
  const now = scores(builtIns());
  for (const [name, s] of Object.entries(now)) t.diagnostic(`${name}: precision ${s.precision}, recall ${s.recall}, ${s.personShare} reach a person, ${s.wordsPerPersonItem} words an item, path ${s.pathLength}`);
  assert.deepEqual(Object.keys(now), ['engineering team', 'product team', 'whole company']);
  for (const s of Object.values(now)) {
    assert.ok(s.precision >= TARGET.precision && s.recall >= TARGET.recall);
    assert.ok(s.personShare <= TARGET.personShare);
  }
  assert.deepEqual(routingRegressions(now, BASELINE), []);
});

test('pointing one built-in role at the wrong role fails the baseline check', () => {
  const packs = builtIns().map((p) => (p.name === 'developer' ? { ...p, reportsTo: ['architect'] } : p));
  const problems = routingRegressions(scores(packs), BASELINE);
  assert.ok(problems.some((p) => /^engineering team: routing precision 0\.\d+ is below 1$/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /^whole company: routing recall 0\.\d+ is below 1$/.test(p)), problems.join('\n'));
});

test('dropping a watch, or sending everything to a person, fails the baseline check', () => {
  const unwatched = builtIns().map((p) => (p.name === 'qa' ? { ...p, watches: [] } : p));
  assert.ok(routingRegressions(scores(unwatched), BASELINE).some((p) => p.startsWith('engineering team: routing recall')));
  const loud = SCENARIOS.map((sc) => ({ ...sc, planted: sc.planted.map((pl) => ({ ...pl, finding: { ...pl.finding, severity: 'high' as const } })) }));
  const packs = builtIns();
  const now = Object.fromEntries(loud.map((sc) => [sc.name, runScenario(sc, packs)]));
  const problems = routingRegressions(now, BASELINE);
  assert.ok(problems.some((p) => /^product team: 1 of findings reach a person, more than 0\.2$/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /over the target 0\.3$/.test(p)));
});

test('a scenario that names a role nobody defined is refused, not scored', () => {
  assert.throws(() => runScenario({ name: 'typo', enabled: [], planted: [{ from: 'develper', finding: SCENARIOS[0]!.planted[0]!.finding, expect: { to: [], person: false } }] }, builtIns()), /typo: no role 'develper'/);
});

test('the check names each metric that got worse or misses its target', () => {
  const was: RoutingScore = { findings: 10, precision: 1, recall: 1, personShare: 0.2, personAccuracy: 1, wordsPerPersonItem: 10, pathLength: 2 };
  const is: RoutingScore = { ...was, precision: 0.8, recall: 0.85, personAccuracy: 0.9, wordsPerPersonItem: 40 };
  assert.deepEqual(routingRegressions({ team: is }, { team: was, gone: was }), [
    'team: routing precision 0.8 is below 1', 'team: routing recall 0.85 is below 1', 'team: person accuracy 0.9 is below 1',
    'team: a person reads 40 words an item, more than 10', 'gone: did not run',
    'team: routing precision 0.8 is under the target 0.9', 'team: routing recall 0.85 is under the target 0.9',
  ]);
});
