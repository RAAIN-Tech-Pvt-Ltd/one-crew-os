// The contract every DevEnvironmentPort must keep. An adapter passes by being handed to `portConformance`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DevEnvironmentPort } from '../src/core/devenv.ts';

export interface Harness {
  port: DevEnvironmentPort;
  /** A project that exists, and a way to make it print a line while it runs. */
  project: string;
  emit(line: string): void;
}

export function portConformance(label: string, make: () => Promise<Harness> | Harness): void {
  test(`${label}: an unknown project is refused by every operation`, async () => {
    const { port } = await make();
    for (const r of [await port.start('nope'), await port.stop('nope'), await port.restart('nope'), await port.rebuild('nope'), await port.status('nope'), await port.logs('nope', 5), await port.sendInput('nope', 'x'), await port.mute('nope', true), await port.health('nope'), await port.ready('nope')]) {
      assert.ok(!r.ok && r.reason === 'unknown-project');
    }
  });

  test(`${label}: start runs it once, status says so, and stop ends it`, async () => {
    const { port, project } = await make();
    const first = await port.start(project);
    assert.ok(first.ok && first.value.running);
    const again = await port.start(project);
    assert.ok(again.ok && again.value.pid === first.value.pid, 'a second start does not start a second copy');
    const s = await port.status(project);
    assert.ok(s.ok && s.value.running && s.value.name === project);
    const stopped = await port.stop(project);
    assert.ok(stopped.ok && !stopped.value.running);
    const after = await port.status(project);
    assert.ok(after.ok && !after.value.running);
  });

  test(`${label}: logs, input, ready and health follow the process`, async () => {
    const { port, project, emit } = await make();
    const idle = await port.sendInput(project, 'hi');
    assert.ok(!idle.ok && idle.reason === 'not-running', 'input to a project that is not running is refused');
    const h0 = await port.health(project);
    assert.ok(h0.ok && !h0.value.healthy);
    await port.start(project);
    assert.deepEqual(await port.ready(project), { ok: true, value: false }, 'not ready before it has said anything');
    emit('listening on 3000');
    assert.deepEqual(await port.ready(project), { ok: true, value: true });
    const logs = await port.logs(project, 10);
    assert.ok(logs.ok && logs.value.includes('listening on 3000'));
    const tail = await port.logs(project, 1);
    assert.ok(tail.ok && tail.value.length === 1);
    assert.ok((await port.sendInput(project, 'rs')).ok);
    const h1 = await port.health(project);
    assert.ok(h1.ok && h1.value.healthy);
    assert.ok((await port.mute(project, true)).ok && (await port.mute(project, false)).ok);
  });

  test(`${label}: restart and rebuild leave it running`, async () => {
    const { port, project } = await make();
    await port.start(project);
    const r = await port.restart(project);
    assert.ok(r.ok && r.value.running);
    const b = await port.rebuild(project);
    assert.ok(b.ok && b.value.running);
    await port.stop(project);
  });
}
