import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeServices, discoverServices, procfileServices } from '../src/core/services/discover.ts';
import { linesOf, serviceOf, splitTarget } from '../src/core/services/streams.ts';
import { barRows, tabsLine, type ServiceStatus } from '../src/core/services/bar.ts';
import { servicePanel } from '../src/core/services/panel.ts';

const COMPOSE = `# comment
services:
  api:
    build: .
    ports:
      - "127.0.0.1:8787:8787"
  worker:
    image: x
    command: run
  gateway:
    ports:
      - 8080:80
      - "9000"
volumes:
  data:
`;

test('compose services and their host ports are read, and nothing outside services:', () => {
  assert.deepEqual(composeServices(COMPOSE).map((s) => [s.name, s.port]), [['api', 8787], ['worker', undefined], ['gateway', 8080]]);
  assert.deepEqual(composeServices('version: "3"\n'), []);
});

test('a Procfile gives its processes; a folder with neither gives none, and a given list wins', () => {
  assert.deepEqual(procfileServices('web: node a.js\nworker: node b.js\n# no\n').map((s) => s.name), ['web', 'worker']);
  const dir = mkdtempSync(join(tmpdir(), 'svc-'));
  try {
    assert.deepEqual(discoverServices(dir), []);
    writeFileSync(join(dir, 'Procfile'), 'web: x\n');
    assert.deepEqual(discoverServices(dir).map((s) => s.source), ['procfile']);
    writeFileSync(join(dir, 'compose.yml'), COMPOSE);
    assert.equal(discoverServices(dir).length, 3, 'compose is read before the Procfile');
    assert.deepEqual(discoverServices(dir, ['a', 'b c', 'd']).map((s) => s.name), ['a', 'd'], 'a given list wins; an unsafe name is dropped');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('interleaved output goes to its own service only, and unlabelled lines to none', () => {
  const names = ['api', 'worker', 'gateway'];
  const out = [
    'api     | listening on 8787', '\u001b[36mworker\u001b[0m  | job 1 started', 'api     | GET /x 200', '10:00:01 gateway.1 | up',
    'plain line with a | bar', 'worker  | job 1 done: api | not a prefix', 'other   | not a service',
  ];
  assert.deepEqual(linesOf(out, 'api', names), ['api     | listening on 8787', 'api     | GET /x 200']);
  assert.equal(linesOf(out, 'worker', names).length, 2);
  assert.deepEqual(linesOf(out, 'gateway', names), ['10:00:01 gateway.1 | up']);
  assert.equal(linesOf(out, undefined, names).length, out.length, 'the merged view has every line');
  const sum = names.reduce((n, s) => n + linesOf(out, s, names).length, 0);
  assert.equal(sum, 5, 'each labelled line is in exactly one tab');
  assert.equal(serviceOf('other   | x', names), undefined);
  assert.deepEqual(splitTarget('backend/api'), { project: 'backend', service: 'api' });
  assert.deepEqual(splitTarget('backend'), { project: 'backend' });
});

test('the status bar keeps every service whichever tab is open', () => {
  const st: ServiceStatus[] = [
    { name: 'api', state: 'running', port: 8787, health: 'up' },
    { name: 'worker', state: 'running', health: 'down', restarts: 2, lastError: 'exit 1' },
    { name: 'gateway', state: 'stopped', port: 8080 },
  ];
  const names = st.map((s) => s.name);
  const bar = barRows(st, 80);
  assert.equal(bar.length, 3);
  assert.match(bar[0]!, /api\s+running\s+:8787\s+up/);
  assert.match(bar[1]!, /^! worker.*restarts 2\s+exit 1/);
  for (const tab of [undefined, 'api', 'worker', 'gateway']) {
    assert.match(tabsLine(names, tab, 80), tab ? new RegExp(`\\[${tab}\\]`) : /\[all\]/);
    assert.deepEqual(barRows(st, 80), bar, 'the bar does not change with the tab');
  }
  assert.ok(barRows(st, 20).every((r) => r.length <= 20));
});

test('the service panel keeps every service in its bar whichever tab is open, and a project with none has no panel', () => {
  const defs = [{ name: 'api', port: 8787, source: 'compose' as const }, { name: 'worker', source: 'compose' as const }, { name: 'gateway', port: 8080, source: 'compose' as const }];
  const out = ['api | a', 'worker | w', 'gateway | g', 'api | b'];
  const probe = (p: number) => p === 8787;
  const all = servicePanel(defs, true, probe, out, undefined, 100)!;
  const one = servicePanel(defs, true, probe, out, 'worker', 100)!;
  assert.deepEqual(one.bar, all.bar, 'the bar does not change with the tab');
  assert.equal(all.bar.length, 3);
  assert.match(all.bar[0]!, /api .*:8787 +up/);
  assert.match(all.bar[2]!, /^! gateway/, 'a port that does not answer is marked');
  assert.equal(all.tabs.startsWith('[all]'), true);
  assert.match(one.tabs, /\[worker\]/);
  assert.deepEqual(one.lines, ['worker | w']);
  assert.equal(all.lines.length, 4);
  assert.equal(servicePanel(defs, true, probe, out, 'nope', 100)!.active, undefined, 'an unknown tab is the merged one');
  assert.equal(servicePanel(defs, false, probe, out, undefined, 100)!.bar[0]!.startsWith('- api'), true);
  assert.equal(servicePanel([], true, probe, out, undefined, 100), undefined, 'no services is the single stream as before');
});
