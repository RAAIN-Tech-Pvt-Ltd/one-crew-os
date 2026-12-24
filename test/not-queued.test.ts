// A run that should wait for a reset but whose arguments cannot be saved says `not-queued`, not `queued`, and no
// consumer prints `Queued as ;` or `requeued as `.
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

const H = 3_600_000;

test('a run with argsFor past a limit reports the distinct not-queued status, not an empty queued id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-not-queued-'));
  try {
    const store = new AgentOpsStore(join(dir, 'ops'));
    const account: Account = { id: 'a', provider: 'claude', label: 'a', auth: 'cli-default', priority: 5, enabled: true };
    store.saveAccounts([account]);
    // The session window is spent; the provider says a weekly limit; nothing else can run.
    store.recordCapacity('a', { rate_limits: { five_hour: { used_percentage: 100, resets_at: Math.round((Date.now() + H) / 1000) } } }, Date.now());
    const spawner: Spawner = async () => ({ code: 1, stdout: 'You have hit your weekly usage limit', stderr: '' });
    const outcome = await runTask(
      { store, ledger: new LedgerStore(store.ledgerRoot(), 'testbox'), spawner, facts: async () => ({ branch: 'b', worktree: dir, changedFiles: [] }) },
      { prompt: 'x', cwd: dir, argsFor: () => [] },
    );
    assert.equal(outcome.status, 'not-queued', JSON.stringify(outcome));
    if (outcome.status === 'not-queued') {
      assert.match(outcome.reason, /cannot be saved/);
      assert.ok(outcome.until > 0);
      assert.ok(outcome.decisions.some((d) => /not queued/.test(d)));
    }
    assert.equal(store.queue().length, 0, 'nothing was saved to run later');
    assert.ok(!JSON.stringify(outcome).includes('Queued as ;'));
    assert.ok(!JSON.stringify(outcome).includes('requeued as `'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
