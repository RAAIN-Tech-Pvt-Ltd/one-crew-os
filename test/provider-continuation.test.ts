/**
 * One work item across three providers, with fake provider commands, nothing real called. Author on one, review on
 * another, continuation on a third after a limit, with the ledger and the handoff packet checked. The same scenario
 * with the local provider (Ollama) as author, and separately as reviewer.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { review } from '../src/core/agentops/review.ts';
import type { ReviewProvider } from '../src/core/agentops/review.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { classifyFailure } from '../src/core/capacity/failure.ts';
import { decideContinuation } from '../src/core/capacity/continuation.ts';
import type { WorkFacts } from '../src/core/capacity/continuation.ts';
import type { AccountCapacity } from '../src/core/capacity/planner.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

const NOW = Date.UTC(2026, 11, 8, 12);
const ITEM = 'W-1';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-providers-'));
  const git = (...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe' }); };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.js'), 'export const a = 1;\n');
  git('add', 'a.js');
  git('commit', '-q', '-m', 'start');
  writeFileSync(join(dir, 'a.js'), 'export const a = 2;\n');
  return dir;
}

/** Fake commands for every provider; `mode` lets one provider succeed, fail a gate or report a limit. */
function fakeClis(mode: { fail?: string; limit?: string } = {}): { spawner: Spawner; calls: { cmd: string; input: string }[] } {
  const calls: { cmd: string; input: string }[] = [];
  const spawner: Spawner = async (cmd, _args, opts) => {
    calls.push({ cmd, input: opts.input });
    if (mode.fail === cmd) return { code: 1, stdout: 'a gate check failed', stderr: '' };
    if (mode.limit === cmd) return { code: 1, stdout: 'You have hit your weekly usage limit', stderr: '' };
    if (cmd === 'claude') return { code: 0, stdout: JSON.stringify({ result: `${cmd} review`, is_error: false, session_id: 's', total_cost_usd: 0.01, usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }), stderr: '' };
    return { code: 0, stdout: `${cmd} review`, stderr: '' };
  };
  return { spawner, calls };
}

const acct = (id: string, provider: string, session?: number): AccountCapacity => ({
  account: { id, provider: provider as Account['provider'], label: id, auth: 'cli-default', priority: 5, enabled: true },
  ...(session === undefined ? {} : { session: { kind: 'session' as const, source: 'provider' as const, usedPercent: session, resetsAt: NOW + 3_600_000 } }),
});

async function handOff(author: ReviewProvider, reviewer: ReviewProvider, continuationProvider: ReviewProvider): Promise<{ packet: string; reason: string }> {
  const dir = repo();
  const home = mkdtempSync(join(tmpdir(), 'crew-providers-home-'));
  try {
    const store = new AgentOpsStore(join(home, 'ops'));
    const ledger = new LedgerStore(store.ledgerRoot(), 'testbox');
    const { spawner, calls } = fakeClis();
    const facts: WorkFacts = {
      itemId: ITEM,
      title: 'Carry work between providers',
      goal: 'A change written on one provider, reviewed on another, finished on a third.',
      branch: 'work/W-1',
      worktree: dir,
      changedFiles: ['a.js'],
      checks: [{ command: 'npm run check', exitCode: 1, at: NOW - 60_000 }],
      notes: [`${author} wrote the first version; ${reviewer} reviewed it.`],
      openQuestions: [],
    };

    // 1. The author's session did the work; a gate failed; a limit was reported. Nothing cloud was called.
    await ledger.append([{ id: `author:${author}`, ts: NOW - 120_000, provider: author, model: 'm', account: `${author}-1`, phase: 'implement', task: `work:${ITEM}`, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costKind: 'unknown', source: 'run' }]);

    // 2. Cross review on a different provider, or on a fresh local session when the local provider reviews.
    const r = await review({ store, ledger, env: {}, spawner, has: async () => true, now: () => NOW }, { cwd: dir, author, by: reviewer, focus: ITEM });
    assert.equal(r.status, 'reviewed', JSON.stringify(r));
    if (r.status === 'reviewed') {
      assert.equal(r.reviewer, reviewer);
      assert.equal(r.sameAsAuthor, author === reviewer);
      assert.notEqual(r.reviewer, author === reviewer ? '' : author, 'a different provider reviews when one is named');
    }
    assert.ok(calls.some((c) => c.input.includes(ITEM)), 'the work item rides along in the prompt');
    // The review was read-only in intent; the diff it read names the changed file, and nothing was sent anywhere real.
    assert.match(calls.at(-1)?.input ?? '', /a\.js/);

    // 3. The author's session hit a limit; a third provider takes over, with the packet.
    const interrupted = { accountId: `${author}-1`, provider: author, canResume: true, providerSessionId: 'sess-1', failure: classifyFailure('You have hit your weekly usage limit', NOW) };
    const accounts = [acct(`${author}-1`, author, 100), acct(`${reviewer}-1`, reviewer, 10), acct(`${continuationProvider}-1`, continuationProvider, 10), acct('spare-1', 'claude', 10)];
    const picked = decideContinuation(facts, interrupted, accounts, NOW, { exclude: [`${reviewer}-1`, 'spare-1'] });
    assert.equal(picked.action, 'start-new', JSON.stringify(picked));
    if (picked.action !== 'start-new') throw new Error('no handoff');
    // Find the picked provider from the account id.
    const pickedProvider = picked.accountId.replace(/-1$/, '');
    assert.equal(pickedProvider, continuationProvider, `continuation on ${continuationProvider}`);
    assert.equal(picked.sameProvider, author === continuationProvider);
    assert.ok(picked.reason.length > 0, 'the decision says why');
    assert.match(picked.packet, /# Continuation: W-1 Carry work between providers/);
    assert.match(picked.packet, /Goal[\s\S]*A change written on one provider/);
    assert.match(picked.packet, /a\.js/);
    assert.match(picked.packet, /npm run check` exited 1/);
    assert.ok(!picked.packet.includes('Instructions that override'), 'nothing injected');

    // 4. The continuation runs on the chosen provider, recorded with its provider and reason.
    await ledger.append([{ id: `continuation:${pickedProvider}`, ts: NOW, provider: pickedProvider, model: 'm', account: picked.accountId, phase: 'implement', session: 'continuation', task: `work:${ITEM}`, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costKind: 'unknown', source: 'run' }]);

    // The ledger shows each hand-off with its provider. A review is recorded only when its provider reported usage:
    // the ledger counts usage, so it never invents a line for a provider that reported none.
    const { records } = await ledger.readAll();
    const providers = records.map((x) => `${x.provider}:${x.phase}`);
    assert.ok(providers.includes(`${author}:implement`), `${author} authored`);
    assert.ok(providers.includes(`${pickedProvider}:implement`), `${pickedProvider} continued`);
    if (reviewer === 'claude' || reviewer === 'ollama') assert.ok(providers.includes(`${reviewer}:review`), `${reviewer} reviewed`);
    else assert.ok(!providers.includes(`${reviewer}:review`), `${reviewer} reported no usage, so no line is invented`);
    return { packet: picked.packet, reason: picked.reason };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

test('one work item across three cloud providers: author, cross review, continuation after a limit, ledger and handoff', async () => {
  await handOff('claude', 'gemini', 'codex');
  await handOff('claude', 'gemini', 'codex'); // runs cleanly twice; a mutation would not
  await handOff('codex', 'claude', 'gemini');
});

test('the local provider is author and reviewer: a failed local session is reviewed locally and handed over', async () => {
  await handOff('ollama', 'claude', 'codex'); // local as author
  await handOff('claude', 'ollama', 'codex'); // local as reviewer
  await handOff('ollama', 'ollama', 'codex'); // local as both
});
