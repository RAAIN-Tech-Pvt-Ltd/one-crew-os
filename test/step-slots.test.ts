import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Steps take the person's own lock in their data home, so this test has its own and is not inside another step.
process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-slots-home-'));
delete process.env.ONECREW_STEP_LOCK_HELD;
const { stepSlots, takeSlot } = await import('../src/core/step-slots.ts');
const { machineProblems } = await import('../src/core/server-doctor.ts');
const { runChecks } = await import('../src/core/standards/checks.ts');
const { defaultOptions } = await import('../src/core/standards/options.ts');
const { allowChecks } = await import('../src/core/trust.ts');

const noWait = () => new Promise<void>((r) => setTimeout(r, 20));

test('the number of slots is the setting, or half the processors, and a bad setting is refused', () => {
  assert.equal(stepSlots({}, 16), 8);
  assert.equal(stepSlots({}, 1), 1, 'at least one');
  assert.equal(stepSlots({ ONECREW_STEP_SLOTS: '3' }, 16), 3);
  assert.throws(() => stepSlots({ ONECREW_STEP_SLOTS: 'lots' }), /ONECREW_STEP_SLOTS=lots is not a number of slots/);
  assert.match(machineProblems('/var/lib/onecrew', 3, { ONECREW_STEP_SLOTS: '0' }).join('\n'), /is not a number of slots/, 'doctor server names it');
  assert.deepEqual(machineProblems('/var/lib/onecrew', 3, { ONECREW_STEP_SLOTS: '2' }), []);
});

test('with every slot held, the next step waits until one is free, across people', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'crew-shared-'));
  try {
    // Ann's and Ben's steps take the server's two slots; Cara's waits and is told who holds them.
    const ann = await takeSlot(shared, 2, { pause: noWait });
    const ben = await takeSlot(shared, 2, { pause: noWait });
    assert.ok(ann && ben);
    let told: string[] | null = null;
    const cara: { release: (() => void) | null } = { release: null };
    const waiting = takeSlot(shared, 2, { pause: noWait, waiting: (h) => { told = h; } }).then((r) => { cara.release = r; });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(cara.release, null, 'no slot was free');
    assert.equal(told!.length, 2, 'the wait names both holders');
    ann();
    await waiting;
    assert.ok(cara.release, 'a freed slot is taken');
    ben(); (cara.release as unknown as () => void)();
    assert.equal(existsSync(join(shared, 'steps', 'slot-0')) || existsSync(join(shared, 'steps', 'slot-1')), false, 'all released');
  } finally { rmSync(shared, { recursive: true, force: true }); }
});

test('a slot left by a dead process is taken over, a live one is not, and a replaced run stops waiting', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'crew-shared-'));
  try {
    mkdirSync(join(shared, 'steps', 'slot-0'), { recursive: true });
    writeFileSync(join(shared, 'steps', 'slot-0', 'pid'), '2147483646 ann');
    const got = await takeSlot(shared, 1, { pause: noWait });
    assert.ok(got, 'the dead holder does not block');
    assert.match(readFileSync(join(shared, 'steps', 'slot-0', 'pid'), 'utf8'), new RegExp(`^${process.pid} `));
    let stopped = false;
    const t = takeSlot(shared, 1, { pause: noWait, stop: () => stopped });
    setTimeout(() => { stopped = true; }, 100);
    assert.equal(await t, null, 'a live holder is waited for, until the run is replaced');
    got();
  } finally { rmSync(shared, { recursive: true, force: true }); }
});

test('on a marked server a check step runs inside a slot, and a laptop takes none', async () => {
  const shared = mkdtempSync(join(tmpdir(), 'crew-shared-'));
  const before = process.env.ONECREW_SHARED_DIR;
  try {
    const root = mkdtempSync(join(tmpdir(), 'crew-slots-repo-'));
    const seen = join(root, 'seen.txt');
    const o = defaultOptions('demo');
    o.steps.fast = [{ id: 's', command: `node -e "require('fs').writeFileSync(process.argv[1], String(require('fs').existsSync(process.argv[2])))" "${seen}" "${join(shared, 'steps', 'slot-0')}"` }];
    allowChecks(root, o);
    const only = { tier: 'fast' as const, only: ['step:s'], files: [] as string[] };
    process.env.ONECREW_SHARED_DIR = shared;
    process.env.ONECREW_STEP_SLOTS = '1';
    assert.ok((await runChecks(root, o, only)).ok);
    assert.equal(readFileSync(seen, 'utf8'), 'true', 'the slot was held while the step ran');
    assert.equal(existsSync(join(shared, 'steps', 'slot-0')), false, 'and released after');
    process.env.ONECREW_SHARED_DIR = 'off';
    assert.ok((await runChecks(root, o, only)).ok);
    assert.equal(readFileSync(seen, 'utf8'), 'false', 'not a shared server: no slot');
  } finally {
    if (before === undefined) delete process.env.ONECREW_SHARED_DIR; else process.env.ONECREW_SHARED_DIR = before;
    delete process.env.ONECREW_STEP_SLOTS;
    rmSync(shared, { recursive: true, force: true });
  }
});
