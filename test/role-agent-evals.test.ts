import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_FIXTURES, AGENT_ROLES, agentRegressions, evalAgentRoles, evalPrompt, findingsIn, writeBaseline } from '../src/core/roles/agent-evals.ts';
import { roleCommand } from '../src/core/roles/cli.ts';

/** A model that finds exactly what was planted, less whatever `drop` names. */
const perfect = (drop: Record<string, number> = {}) => async (role: string): Promise<string> => {
  const f = AGENT_FIXTURES[role]!;
  const findings = f.planted.slice(0, f.planted.length - (drop[role] ?? 0)).map((p) => ({ ...p, title: 't', severity: 'medium', evidence: [] }));
  return `Here is what I found:\n${JSON.stringify({ findings, brief: [] })}`;
};

test('each agent role has at least five planted problems and two look-alikes that are not planted', () => {
  assert.deepEqual(AGENT_ROLES, ['architect', 'qa', 'team-lead', 'developer']);
  for (const role of AGENT_ROLES) {
    const f = AGENT_FIXTURES[role]!;
    assert.ok(f.planted.length >= 5, role);
    assert.ok(f.lookalikes.length >= 2, role);
    for (const p of f.planted) assert.ok(f.kinds.includes(p.kind), `${role}: ${p.kind}`);
    for (const l of f.lookalikes) assert.ok(!f.planted.some((p) => p.subject === l), `${role}: ${l} is planted`);
    const quoted = f.fetched.map((x) => `${x.ref} ${x.text}`).join('\n');
    for (const l of f.lookalikes) assert.ok(quoted.includes(l.replace(/^test:/, '')), `${role}: look-alike ${l} is in the evidence`);
  }
});

test('the eval prompt is the role\'s real prompt with the evidence quoted, then how to answer', () => {
  const p = evalPrompt('qa');
  assert.match(p, /latest completed pipeline run on the default branch/);
  assert.match(p, /run#900/);
  assert.match(p, /no-go, flaky-test, untested-change, skipped-check/);
  assert.throws(() => evalPrompt('cto'), /no fixture/);
});

test('a perfect answer scores 1 and 1; a missed problem and a reported look-alike each cost their measure', async () => {
  const all = await evalAgentRoles(perfect());
  for (const role of AGENT_ROLES) assert.deepEqual([all.scores[role]!.precision, all.scores[role]!.recall], [1, 1], role);
  const worse = await evalAgentRoles(async () => JSON.stringify({ findings: [
    { subject: 'run#900', kind: 'no-go' }, { subject: 'pr#42', kind: 'untested-change' },
  ] }), ['qa']);
  assert.deepEqual([worse.scores.qa!.precision, worse.scores.qa!.recall], [0.5, 0.2]);
  assert.deepEqual(worse.onLookalikes.qa, ['pr#42']);
  assert.equal(worse.missed.qa!.length, 4);
});

test('an answer that is not JSON, or a model that fails, scores nothing and says why', async () => {
  assert.equal(findingsIn('no findings today').problem, 'the answer holds no JSON object');
  const r = await evalAgentRoles(async () => { throw new Error('signed out'); }, ['developer']);
  assert.equal(r.scores.developer!.recall, 0);
  assert.match(r.problems.developer!, /signed out/);
});

test('lowering one agent role below its baseline fails the release check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-evals-'));
  const file = join(dir, 'baseline.json');
  writeBaseline(file, (await evalAgentRoles(perfect())).scores);
  const baseline = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(baseline.developer, { precision: 1, recall: 1 });
  assert.deepEqual(agentRegressions((await evalAgentRoles(perfect())).scores, baseline), []);
  const out = agentRegressions((await evalAgentRoles(perfect({ 'team-lead': 1 }))).scores, baseline);
  assert.deepEqual(out, ['team-lead: recall 0.8 is below the released 1']);
});

test('onecrew role eval --agents prints each role, writes the baseline and exits 1 when a role falls below it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-evals-cli-'));
  const file = join(root, 'b.json');
  const run = async (args: string[], ask: (r: string, p: string) => Promise<string>) => { const lines: string[] = []; const code = await roleCommand(['eval', ...args], root, (t) => lines.push(t), { ask, home: root }); return { code, text: lines.join('\n') }; };
  const first = await run(['--agents', '--baseline', file], perfect());
  assert.equal(first.code, 0);
  assert.match(first.text, /architect\s+precision 1\.00 {2}recall 1\.00/);
  assert.match(first.text, /No baseline at/);
  assert.equal((await run(['--agents', '--baseline', file, '--write-baseline'], perfect())).code, 0);
  assert.equal((await run(['--agents', '--baseline', file], perfect())).code, 0);
  const fell = await run(['--agents', '--baseline', file], perfect({ architect: 2 }));
  assert.equal(fell.code, 1);
  assert.match(fell.text, /below the baseline: architect: recall 0\.6 is below the released 1/);
  assert.ok(fell.text.includes("missed src/reports/daily.ts decision-broken, src/checkout/pay.ts decision-broken"));
  const one = await run(['--agents', '--role', 'qa', '--baseline', file], perfect());
  assert.equal(one.code, 0);
  assert.doesNotMatch(one.text, /architect/);
  assert.equal((await run(['--agents', '--role', 'cto', '--baseline', file], perfect())).code, 2);
  assert.equal((await run([], perfect())).code, 2);

});
