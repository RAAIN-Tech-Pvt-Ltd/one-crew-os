// The models screen reads each source file at most once per render, and still picks up an edit since the last render.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { screenRows } from '../src/core/routing/screen.ts';
import type { ModelEntry } from '../src/core/routing/router.ts';

const catalog: ModelEntry[] = [{ provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200_000 }];

test('each source file is read once per render; an edited model-policy.json is picked up on the next render', () => {
  const home = mkdtempSync(join(tmpdir(), 'crew-policy-cache-'));
  const work = mkdtempSync(join(tmpdir(), 'crew-policy-cache-work-'));
  try {
    mkdirSync(join(work, '.onecrew'), { recursive: true });
    writeFileSync(join(work, '.onecrew', 'standards.json'), JSON.stringify({})); // marks the standards root

    // Count reads through a fake reader; one render reads each file at most once.
    const reads: string[] = [];
    screenRows(home, work, catalog, ['claude'], (p) => { reads.push(p); return null; });
    const counts = reads.reduce((m, p) => m.set(p, (m.get(p) ?? 0) + 1), new Map<string, number>());
    assert.ok(counts.size > 0, 'sources were read');
    assert.ok([...counts.values()].every((n) => n === 1), `each file read at most once, got ${JSON.stringify([...counts])}`);
    const unique = reads.length === new Set(reads).size;
    assert.ok(unique);

    // The render's own cache: real disk, two renders; an edit between renders is picked up.
    const policyFile = join(home, 'model-policy.json');
    writeFileSync(policyFile, JSON.stringify({}));
    screenRows(home, work, catalog, ['claude']); // prime
    const before = screenRows(home, work, catalog, ['claude']);
    const planBefore = before.find((r) => r.key === 'plan')!.routes[0]!;
    writeFileSync(policyFile, JSON.stringify({ plan: ['claude:haiku'] }));
    const after = screenRows(home, work, catalog, ['claude']);
    const planAfter = after.find((r) => r.key === 'plan')!.routes[0]!;
    assert.notEqual(planBefore.model, 'haiku');
    assert.equal(planAfter.model, 'haiku', 'a render reads afresh; an edit since the last render counts');
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); }
});
