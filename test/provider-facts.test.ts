// Provider facts live in one registry; forms are passed only when verified. Provider type serves screen, pane, runner.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArgs } from '../src/core/agentops/providers.ts';
import type { Account } from '../src/core/capacity/accounts.ts';
import { turnCommand } from '../src/core/agentpane/adapters.ts';
import type { PaneProvider } from '../src/core/agentpane/adapters.ts';
import type { RouteProvider } from '../src/core/routing/route.ts';

const acct = (provider: Account['provider']): Account => ({ id: 'a', provider, label: 'a', auth: 'cli-default', priority: 5, enabled: true });

test('Codex effort reaches the runner, matching the pane form; Gemini resume is passed', () => {
  const codex = buildArgs({ account: acct('codex'), prompt: 'x', cwd: '/', effort: 'high' })!;
  assert.ok(codex.args.includes('-c'));
  assert.ok(codex.args.includes('model_reasoning_effort=high'), `args: ${codex.args.join(' ')}`);
  const pane = turnCommand('codex' satisfies PaneProvider, { edits: false, effort: 'high' });
  assert.ok(pane.args.includes('model_reasoning_effort=high'));
  const gemini = buildArgs({ account: acct('gemini'), prompt: 'x', cwd: '/', resume: 'sess-1' })!;
  assert.ok(gemini.args.includes('--resume') && gemini.args.includes('sess-1'));
});

test('one Provider type serves routes, pane and runner', () => {
  const p: RouteProvider = 'opencode';
  const q: PaneProvider = p as PaneProvider;
  void q;
  const r: Account['provider'] = p;
  void r;
});
