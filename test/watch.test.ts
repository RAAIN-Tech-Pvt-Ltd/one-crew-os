// The passive watch: a slow project, a secret in a log, a paused observer, and what is kept.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchCommand } from '../src/core/watch-cli.ts';
import { DEFAULT_RECORD, Observer, listeners, load, performance, record, save, secretsInLogs, type Sample } from '../src/core/watch.ts';

const NOW = Date.UTC(2026, 11, 4, 12);
const slow = (project: string, ms: number, at: number): Sample => ({ project, at, responseMs: ms });
const fakeKey = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0k1l2';

test('a synthetic slow project gives one performance finding with its evidence', () => {
  const found = performance([slow('api', 1500, 1), slow('api', 1800, 2), slow('api', 2100, 3), slow('api', 200, 4), slow('web', 100, 1)], NOW);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.kind, found[0]!.title, found[0]!.severity], ['performance', 'api answers slowly', 'medium']);
  assert.equal(found[0]!.evidence, '3 of the last 4 samples took over 1000 ms; slowest 2100 ms');
  assert.match(found[0]!.next, /profile its slowest request/);
  assert.equal(performance([slow('api', 1500, 1), slow('api', 1800, 2)], NOW).length, 0, 'two slow samples are noise');
});

test('memory, restarts and a stalled timer are performance findings too', () => {
  const rss = performance([{ project: 'api', at: 1, rssMb: 3000 }], NOW);
  assert.deepEqual([rss[0]!.title, rss[0]!.severity], ['api uses a lot of memory', 'high']);
  const restarts = performance([1, 2, 3, 4, 5].map((pid, i) => ({ project: 'web', at: i, pid })), NOW);
  assert.equal(restarts[0]!.title, 'web keeps restarting');
  assert.equal(performance([{ project: 'web', at: 1, pid: 7 }, { project: 'web', at: 2, pid: 7 }], NOW).length, 0, 'a steady pid is not a restart');
  assert.equal(performance([{ project: 'web', at: 1, stallMs: 4000 }], NOW)[0]!.title, 'The engine stalled');
});

test('a log that contains a secret gives one security finding that names the line and never the secret', () => {
  const found = secretsInLogs([{ project: 'api', file: '/logs/api.log', lines: ['starting', `connected with key ${fakeKey}`, 'ready', `again ${fakeKey}`] }], NOW);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.kind, found[0]!.severity, found[0]!.title], ['security', 'high', 'api wrote an API key to its log']);
  assert.equal(found[0]!.evidence, '/logs/api.log: line 2, 4');
  assert.ok(!JSON.stringify(found).includes(fakeKey), 'the finding holds no secret');
  assert.equal(secretsInLogs([{ project: 'api', file: 'f', lines: ['all quiet'] }], NOW).length, 0);
});

test('only a listener beyond this machine is a finding', () => {
  const f = listeners([{ project: 'web', address: '127.0.0.1', port: 3000 }, { project: 'api', address: '0.0.0.0', port: 4000 }, { project: 'db', address: '::1', port: 5432 }], NOW);
  assert.deepEqual(f.map((x) => [x.title, x.severity]), [['api listens on 0.0.0.0:4000', 'medium']]);
});

test('a paused observer records no new findings; a repeat sighting is counted, not duplicated', () => {
  const obs = new Observer();
  const round = (at: number) => obs.observe([], [{ project: 'api', file: 'api.log', lines: [`token=${'x'.repeat(12)}`] }], [], at);
  let rec = { ...DEFAULT_RECORD, findings: [] as ReturnType<typeof round> };
  const first = record(rec, round(NOW), NOW);
  assert.equal(first.added, 1);
  const again = record(first.rec, round(NOW + 60_000), NOW + 60_000);
  assert.equal(again.added, 0);
  assert.equal(again.rec.findings.length, 1);
  assert.equal(again.rec.findings[0]!.count, 2);
  const paused = record({ ...again.rec, paused: true }, round(NOW + 120_000), NOW + 120_000);
  assert.equal(paused.added, 0);
  assert.deepEqual(paused.rec.findings, again.rec.findings, 'nothing changed while paused');
  rec = paused.rec as typeof rec;
});

test('retention keeps only the most recently seen findings', () => {
  const many = Array.from({ length: 5 }, (_, i) => secretsInLogs([{ project: `p${i}`, file: `f${i}.log`, lines: [`password=${'z'.repeat(10)}`] }], NOW + i)[0]!);
  const kept = record({ ...DEFAULT_RECORD, retention: 3, findings: [] }, many, NOW + 10);
  assert.equal(kept.rec.findings.length, 3);
  assert.deepEqual(kept.rec.findings.map((f) => f.title.split(' ')[0]).sort(), ['p2', 'p3', 'p4'].sort());
});

test('the command pauses and resumes through the record file, lists worst first, and refuses a scan with no engine', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-watch-'));
  const file = join(dir, 'watch.json');
  const out: string[] = [];
  const io = { file, out: (t: string) => out.push(t) };
  save(file, { ...DEFAULT_RECORD, findings: [...performance([{ project: 'web', at: NOW, rssMb: 1500 }], NOW), ...secretsInLogs([{ project: 'api', file: 'api.log', lines: [`key ${fakeKey}`] }], NOW)] });
  assert.equal(await watchCommand([], io), 0);
  assert.match(out[0]!, /samples every 60 s\. 2 finding\(s\)\./);
  assert.match(out[1]!, /^HIGH\s+security\s+api wrote an API key to its log/, 'high severity first');
  assert.equal(await watchCommand(['pause'], io), 0);
  assert.equal(load(file).paused, true);
  assert.equal(await watchCommand(['resume'], io), 0);
  assert.equal(load(file).paused, false);
  assert.equal(await watchCommand(['interval', '5'], io), 2, 'too short an interval is refused');
  assert.equal(await watchCommand(['interval', '30'], io), 0);
  assert.equal(load(file).intervalSec, 30);
  assert.equal(await watchCommand(['scan'], io), 1);
  assert.equal(await watchCommand(['scan'], { ...io, scan: async () => ({ added: 0, paused: true }) }), 0);
  assert.match(out.at(-1)!, /paused, so nothing was recorded/);
  assert.ok(!readFileSync(file, 'utf8').includes(fakeKey), 'the record holds no secret');
  assert.equal(await watchCommand(['clear'], io), 0);
  assert.equal(load(file).findings.length, 0);
});
