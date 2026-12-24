import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerArgs, buildCommand, parseChoices, parseLinks, parseTaskList } from '../src/core/contract.ts';
import { createLineParser, encode } from '../src/core/protocol.ts';
import { descendants, findLeftovers, parsePosixTable, parseWindowsTable, sameProcess } from '../src/core/proc.ts';
import type { ProcInfo } from '../src/core/proc.ts';
import { commonPrefix } from '../src/core/workspace.ts';
import { displayWidth, stripAnsi } from '../src/ui/ansi.ts';
import { workspaceId } from '../src/core/paths.ts';

test('buildCommand builds the Windows dev-run contract', () => {
  const c = buildCommand('C:\\w\\p\\dev-run.ps1', { kind: 'inside' }, ['-Flavor', 'qa'], 'win32');
  assert.equal(c.cmd, 'powershell.exe');
  assert.deepEqual(c.args.slice(-3), ['-Inside', '-Flavor', 'qa']);
  assert.ok(c.args.includes('-NoProfile'));
  const t = buildCommand('x.ps1', { kind: 'task', task: 'list' }, [], 'win32');
  assert.deepEqual(t.args.slice(-2), ['-Task', 'list']);
});

test('buildCommand builds the POSIX dev-run contract', () => {
  const c = buildCommand('/w/p/dev-run.sh', { kind: 'inside' }, ['--rebuild'], 'posix');
  assert.deepEqual([c.cmd, ...c.args], ['bash', '/w/p/dev-run.sh', '--inside', '--rebuild']);
  assert.deepEqual(buildCommand('x.sh', { kind: 'task', task: 'test' }, [], 'posix').args, ['x.sh', '--task', 'test']);
});

test('answers are passed as the parameter the project asked for', () => {
  assert.deepEqual(answerArgs('device', 'emulator:x', 'win32'), ['-Device', 'emulator:x']);
  assert.deepEqual(answerArgs('device', 'emulator:x', 'posix'), ['--device', 'emulator:x']);
});

test('parseTaskList separates tasks from the choices and links markers', () => {
  const t = parseTaskList('test lint choices links\r\nbuild');
  assert.deepEqual(t.tasks, ['test', 'lint', 'build']);
  assert.equal(t.hasChoices, true);
  assert.equal(t.hasLinks, true);
  assert.equal(parseTaskList('test').hasChoices, false);
});

test('parseChoices reads questions, options and notes', () => {
  const c = parseChoices('Q|device|Which device?\nO|Pixel 8|emulator:pixel\nO|Phone|R58M123\n');
  assert.equal(c.kind, 'question');
  assert.equal(c.param, 'device');
  assert.equal(c.prompt, 'Which device?');
  assert.deepEqual(c.options, [{ label: 'Pixel 8', value: 'emulator:pixel' }, { label: 'Phone', value: 'R58M123' }]);
  assert.deepEqual(parseChoices('N|connect a device first'), { kind: 'note', note: 'connect a device first', options: [] });
  assert.equal(parseChoices('').kind, 'none');
});

test('parseLinks keeps a url that contains a pipe-free colon path', () => {
  assert.deepEqual(parseLinks('Gateway|http://localhost:8000\n\nbad line'), [{ label: 'Gateway', url: 'http://localhost:8000' }]);
});

test('commonPrefix strips whole dash-terminated segments only', () => {
  assert.equal(commonPrefix(['shop-main-backend', 'shop-main-web', 'shop-main-partner-demo']), 'shop-main-');
  assert.equal(commonPrefix(['api', 'web']), '');
  assert.equal(commonPrefix(['webapp', 'webshop']), '');
  assert.equal(commonPrefix(['only-one']), '');
});

test('line parser reassembles split frames and drops garbage', () => {
  const got: unknown[] = [];
  const feed = createLineParser((m) => got.push(m));
  const line = encode({ event: 'notice', text: 'hi' });
  feed(line.slice(0, 5));
  feed(line.slice(5));
  feed('not json\n');
  feed(line + line);
  assert.equal(got.length, 3);
});

test('stripAnsi removes colour and cursor codes', () => {
  assert.equal(stripAnsi('\u001b[32mok\u001b[0m \u001b[2K\u001b[1Gdone'), 'ok done');
});

test('displayWidth ignores colour codes and counts wide characters twice', () => {
  assert.equal(displayWidth('\u001b[32mok\u001b[0m'), 2);
  assert.equal(displayWidth('仓库'), 4, 'a CJK character occupies two columns');
  assert.equal(displayWidth('e\u0301'), 1, 'a combining mark adds no column');
});

test('workspace ids are stable and case-insensitive on Windows', () => {
  assert.equal(workspaceId('C:\\a\\Repo'), workspaceId('C:\\a\\Repo'));
  assert.match(workspaceId('/x/My Repo'), /^my-repo-[0-9a-f]{10}$/);
});

const T0 = '2026-11-27T10:00:00.000Z';
const table: ProcInfo[] = [
  { pid: 100, ppid: 1, created: T0, cmd: 'powershell.exe -File C:\\W\\acme-web\\dev-run.ps1 -Inside' },
  { pid: 101, ppid: 100, created: T0, cmd: 'node server.js' },
  { pid: 102, ppid: 101, created: T0, cmd: 'node child.js' },
  { pid: 200, ppid: 1, created: T0, cmd: 'powershell.exe -File C:\\W\\acme-web\\dev-run.ps1 -Task test' },
  { pid: 300, ppid: 1, created: T0, cmd: 'notepad.exe' },
];

test('sameProcess rejects a reused pid (start time or command line differs)', () => {
  const marker = 'c:\\w\\acme-web\\dev-run.ps1';
  assert.ok(sameProcess(table, { pid: 100, created: T0, marker }));
  assert.equal(sameProcess(table, { pid: 100, created: '2026-11-27T09:00:00.000Z', marker }), null);
  assert.equal(sameProcess(table, { pid: 300, created: T0, marker }), null);
  assert.equal(sameProcess(table, { pid: 999, created: T0, marker }), null);
});

test('descendants walks the whole tree', () => {
  assert.deepEqual(descendants(table, 100).map((p) => p.pid).sort(), [101, 102]);
});

test('findLeftovers reports roots only, and skips owned processes', () => {
  const runners = ['C:\\W\\acme-web\\dev-run.ps1'];
  const found = findLeftovers(table, runners, new Set(), 1);
  assert.deepEqual(found.map((f) => [f.pid, f.kind]), [[100, 'project'], [200, 'project']]);
  assert.deepEqual(findLeftovers(table, runners, new Set([100]), 1).map((f) => f.pid), [200]);
});

test('process table parsers handle one row, many rows and POSIX ps output', () => {
  assert.equal(parseWindowsTable('{"pid":4,"ppid":0,"created":"","cmd":null}').length, 1);
  assert.equal(parseWindowsTable('[{"pid":4,"ppid":0,"created":"","cmd":"a"},{"pid":5,"ppid":4,"created":"","cmd":"b"}]').length, 2);
  assert.deepEqual(parseWindowsTable(''), []);
  const posix = parsePosixTable('  42     1 Fri Nov 27 15:00:01 2026 bash dev-run.sh --inside\n  garbage\n');
  assert.equal(posix.length, 1);
  assert.equal(posix[0]?.pid, 42);
  assert.equal(posix[0]?.cmd, 'bash dev-run.sh --inside');
});
