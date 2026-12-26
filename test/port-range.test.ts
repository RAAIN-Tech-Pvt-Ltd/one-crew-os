import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Supervisor } from '../src/core/daemon/supervisor.ts';
import { workspacePaths } from '../src/core/paths.ts';
import { AUTO_SIZE, AUTO_SLOTS, allocatePort, portFree, rangeFrom, withPort } from '../src/core/port-range.ts';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'onecrew-ports-'));
const always = async (): Promise<boolean> => true;

test('each account gets its own range, and only when the server sets one', () => {
  const ann = rangeFrom('auto', 1001)!;
  const ben = rangeFrom('auto', 1002)!;
  assert.equal(ann.end - ann.start + 1, AUTO_SIZE);
  assert.ok(ann.end < ben.start || ben.end < ann.start, 'two accounts never share a port');
  assert.deepEqual(rangeFrom('auto', 1001), ann, 'the same account always gets the same range');
  assert.deepEqual(rangeFrom('auto', 1001 + AUTO_SLOTS), ann, 'ids a whole cycle apart share one; the free-port check still keeps them apart');
  assert.deepEqual(rangeFrom('21000-21099', 1001), { start: 21000, end: 21099 });
  assert.equal(rangeFrom(undefined, 1001), null);
  assert.equal(rangeFrom('off', 1001), null);
  assert.equal(rangeFrom('auto', null), null, 'an account with no numeric id (Windows) gets none');
  for (const bad of ['80-90', '30000-20000', 'lots', '21000-70000']) assert.throws(() => rangeFrom(bad, 1001), /is not a port range/);
});

test('a project keeps its port, two projects never share one, and a port in use is skipped', async () => {
  const dir = scratch();
  try {
    const file = join(dir, 'ports.json');
    const range = { start: 30000, end: 30002 };
    const web = await allocatePort(file, 'ws/web', range, always);
    const api = await allocatePort(file, 'ws/api', range, always);
    assert.notEqual(web, api);
    assert.equal(await allocatePort(file, 'ws/web', range, always), web, 'the same project gets the same port again');
    const busy = new Set([web]);
    const moved = await allocatePort(file, 'ws/web', range, async (p) => !busy.has(p));
    assert.notEqual(moved, web);
    assert.notEqual(moved, api);
    await assert.rejects(allocatePort(file, 'ws/docs', range, async () => false), /every port in your range 30000-30002 is in use/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a port something listens on is not free', async () => {
  const server = createServer();
  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  try {
    assert.equal(await portFree(port), false);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal(await portFree(port), true);
});

test('a PORT the person set is kept, and no range means no PORT', async () => {
  const dir = scratch();
  try {
    assert.deepEqual(await withPort({ PORT: '5000', ONECREW_PORT_RANGE: 'auto' }, 'ws/web', dir, 1001, always), { env: { PORT: '5000', ONECREW_PORT_RANGE: 'auto' } });
    assert.deepEqual(await withPort({ HOME: '/x' }, 'ws/web', dir, 1001, always), { env: { HOME: '/x' } });
    assert.equal(existsSync(join(dir, 'ports.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A workspace with one project that writes the PORT it was started with, then waits. */
function person(base: string, who: string): { root: string; paths: ReturnType<typeof workspacePaths> } {
  const root = join(base, `${who}-repo`);
  mkdirSync(join(root, 'site'), { recursive: true });
  const paths = workspacePaths(root, join(base, `${who}-home`));
  mkdirSync(paths.dir, { recursive: true });
  const command = `node -e "require('fs').writeFileSync('port.txt', process.env.PORT || 'none'); setInterval(() => {}, 1000)"`;
  writeFileSync(paths.config, JSON.stringify({ extraProjects: [{ name: 'site', dir: join(root, 'site'), kind: 'scripts', command }] }));
  return { root, paths };
}

async function portOf(root: string): Promise<string> {
  const file = join(root, 'site', 'port.txt');
  for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  return readFileSync(file, 'utf8');
}

test('two people starting the same project get different ports from their own ranges', async () => {
  const base = scratch();
  const ann = person(base, 'ann');
  const ben = person(base, 'ben');
  const annSup = new Supervisor(ann.root, ann.paths, () => {});
  const benSup = new Supervisor(ben.root, ben.paths, () => {});
  try {
    await annSup.start({ project: 'site', extra: [], env: { ...process.env, PORT: undefined, ONECREW_PORT_RANGE: '41000-41009' } });
    await benSup.start({ project: 'site', extra: [], env: { ...process.env, PORT: undefined, ONECREW_PORT_RANGE: '41010-41019' } });
    const a = Number(await portOf(ann.root));
    const b = Number(await portOf(ben.root));
    assert.ok(a >= 41000 && a <= 41009, `Ann's port ${a} is in her range`);
    assert.ok(b >= 41010 && b <= 41019, `Ben's port ${b} is in his range`);
    assert.match(readFileSync(join(ann.paths.logs, 'site.log'), 'utf8'), /PORT=\d+, from your port range 41000-41009/);
  } finally {
    await annSup.stop(['site']);
    await benSup.stop(['site']);
    rmSync(base, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  }
});

test('on a laptop with no range set, a project starts without a PORT from onecrew', async () => {
  const base = scratch();
  const ann = person(base, 'ann');
  const sup = new Supervisor(ann.root, ann.paths, () => {});
  try {
    await sup.start({ project: 'site', extra: [], env: { ...process.env, PORT: undefined, ONECREW_PORT_RANGE: undefined } });
    assert.equal(await portOf(ann.root), 'none');
  } finally {
    await sup.stop(['site']);
    rmSync(base, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  }
});
