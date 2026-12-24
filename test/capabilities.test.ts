import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { CAPABILITIES, CAPABILITY_NAMES, capabilityProblem, capabilityRows, type Capabilities } from '../src/core/agentops/capabilities.ts';
import { checkProvider } from '../src/core/agentops/drift.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Provider } from '../src/core/capacity/accounts.ts';

const ROOT = join(import.meta.dirname, '..');

// A provider that declares one operation of each state, so a report that smoothed them over would be caught.
const fake = (): Record<Provider, Capabilities> => ({
  ...CAPABILITIES,
  codex: {
    ...CAPABILITIES.codex,
    pause: { state: 'unsupported', note: 'the fake cannot pause' },
    cancel: { state: 'advisory', note: 'the fake stops only on a timeout' },
    resume: { state: 'confirmed', note: 'the fake resumes', source: 'test/capabilities.test.ts' },
  },
});

function run(args: string[], json = false, table?: Record<Provider, Capabilities>) {
  const home = mkdtempSync(join(tmpdir(), 'onecrew-cap-'));
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t), store: new AgentOpsStore(join(home, 'ops')), now: () => 0, capabilityTable: table };
  return runAgentOps(['capabilities', ...args], json, io).then((code) => ({ code, out: out.join('\n'), err: err.join('\n') }));
}

test('the command reports an unsupported capability of a fake provider as unsupported, and the others as they are', async () => {
  const r = await run(['codex'], true, fake());
  const rows = JSON.parse(r.out) as { capability: string; state: string }[];
  const state = (c: string) => rows.find((x) => x.capability === c)?.state;
  assert.equal(r.code, 0);
  assert.equal(state('pause'), 'unsupported');
  assert.equal(state('cancel'), 'advisory');
  assert.equal(state('resume'), 'confirmed');
  assert.equal(rows.length, CAPABILITY_NAMES.length, 'every operation is reported, none dropped');
  const text = (await run(['codex'], false, fake())).out;
  assert.match(text, /pause\s+unsupported\s+the fake cannot pause/);
  assert.match(text, /resume\s+confirmed\s+the fake resumes\s+\[test\/capabilities\.test\.ts\]/);
});

test('an unsupported operation is refused with a reason, an advisory one only warns, a confirmed one passes', () => {
  const table = fake();
  assert.deepEqual(capabilityProblem('codex', 'pause', table), { fatal: true, text: 'codex cannot pause a run and continue it later: the fake cannot pause' });
  assert.equal(capabilityProblem('codex', 'cancel', table)?.fatal, false);
  assert.match(capabilityProblem('codex', 'cancel', table)?.text ?? '', /advisory: the fake stops only on a timeout/);
  assert.equal(capabilityProblem('codex', 'resume', table), null);
});

test('the real table: Codex and Gemini are not claimed to equal Claude, and the command prints every provider', async () => {
  const rows = capabilityRows(['claude', 'codex', 'gemini']);
  const get = (p: string, c: string) => rows.find((r) => r.provider === p && r.capability === c)!;
  assert.equal(get('claude', 'usage').state, 'confirmed');
  assert.equal(get('codex', 'usage').state, 'unsupported');
  assert.equal(get('gemini', 'configHome').state, 'confirmed');
  assert.equal(get('codex', 'resume').state, 'confirmed', 'checked against the codex help in test/fixtures/provider-help');
  assert.equal(get('gemini', 'resume').state, 'confirmed', 'checked against the gemini help in test/fixtures/provider-help');
  const all = await run([]);
  assert.match(all.out, /^claude\n/m);
  assert.match(all.out, /^gemini\n/m);
  assert.equal((await run(['nope'])).code, 2);
});

test('every confirmed entry names a source that exists, and no entry is empty', () => {
  for (const [provider, caps] of Object.entries(CAPABILITIES)) {
    for (const name of CAPABILITY_NAMES) {
      const e = caps[name];
      assert.ok(e.note.length > 10, `${provider}.${name} has no explanation`);
      if (e.state === 'confirmed') {
        assert.ok(e.source && existsSync(join(ROOT, e.source)), `${provider}.${name} is confirmed with no existing source (${e.source})`);
      } else assert.equal(e.source, undefined, `${provider}.${name}: only a confirmed entry carries a source`);
    }
  }
});

test('a changed pinned version fails with the provider named; an unpinned or matching one does not', async () => {
  const help = 'Usage: claude [options]\n  -p, --print\n  --output-format <f>\n  --resume [id]\n  --model <m>\n';
  const at = (version: string) => async (_c: string, a: string[]) => (a[0] === '--version' ? { code: 0, stdout: `${version}\n`, stderr: '' } : { code: 0, stdout: help, stderr: '' });
  const drifted = await checkProvider('claude', at('2.1.0'), '2.0.0');
  assert.equal(drifted.status, 'version-drift');
  assert.match(drifted.message ?? '', /^claude is 2\.1\.0, but its recorded arguments were checked against 2\.0\.0/);
  assert.equal((await checkProvider('claude', at('2.0.0'), '2.0.0')).status, 'ok');
  assert.equal((await checkProvider('claude', at('9.9.9'), undefined)).status, 'ok', 'nothing pinned, nothing to drift from');
  assert.equal((await checkProvider('claude', async () => ({ code: 0, stdout: 'Usage: claude\n  -p\n', stderr: '' }), '2.0.0')).status, 'missing-options', 'a missing option outranks the version');
});
