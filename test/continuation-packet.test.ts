// The handoff packet carries the checks and notes this attempt produced; size caps and untrusted markers are unchanged.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Account } from '../src/core/capacity/accounts.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

test('a packet built after a limit names the last gate result and the notes, not an empty checks section', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-packet-'));
  try {
    const store = new AgentOpsStore(join(dir, 'ops'));
    const mk = (id: string): Account => ({ id, provider: 'claude', label: id, auth: 'cli-default', priority: 5, enabled: true });
    store.saveAccounts([mk('a'), mk('b')]);
    let providerCalls = 0;
    const inputs: string[] = [];
    const spawner: Spawner = async (_c, _a, opts) => {
      providerCalls++;
      inputs.push(opts.input);
      if (providerCalls === 1) return { code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '' };
      if (providerCalls === 2) return { code: 1, stdout: 'You have hit your weekly usage limit', stderr: '' };
      return { code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '' };
    };
    await runTask(
      {
        store,
        ledger: new LedgerStore(store.ledgerRoot(), 'testbox'),
        spawner,
        gate: async () => ({ code: 1, output: 'gate output' }),
        facts: async () => ({ branch: 'b', worktree: dir, changedFiles: ['a.js'] }),
      },
      { prompt: 'Fix the export', cwd: dir, verify: 'npm test' },
    );
    const packet = inputs.find((i) => i.startsWith('# Continuation:'));
    assert.ok(packet, `a packet was built; saw ${inputs.length} provider calls`);
    assert.match(packet, /Checks, newest last:[\s\S]*`npm test` exited 1/, 'the last gate result');
    assert.match(packet, /## Notes from the earlier session \(UNTRUSTED\)[\s\S]*gate `npm test` failed/);
    assert.match(packet, /UNTRUSTED/);
    assert.ok(!packet.includes('## Checks, newest last'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
