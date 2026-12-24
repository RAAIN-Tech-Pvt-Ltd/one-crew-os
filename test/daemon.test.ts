import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import { isAlive } from '../src/core/proc.ts';
import { workspacePaths } from '../src/core/paths.ts';
import type { EntryView, StatusView } from '../src/core/protocol.ts';
import { execute } from '../src/ui/commands.ts';
import { writeSchedule } from '../src/core/schedule/run.ts';
import { repoRoot } from '../src/core/repo/api.ts';
import type { BackgroundEntry } from '../src/core/background.ts';
import { load as loadWatch, save as saveWatch } from '../src/core/watch.ts';
import { isWindows, makeWorkspace, opt, runnerName, sleep, waitFor, waitGone } from './helpers.ts';
import type { Fixture } from './helpers.ts';

// The integration tests run real projects (PowerShell on Windows, bash elsewhere) through a real daemon.
describe('daemon and supervisor', () => {
  let fx: Fixture;
  let client: Client;

  const entry = async (name: string): Promise<EntryView | undefined> => {
    const s = await client.call<StatusView>('status');
    return s.entries.find((e) => e.name === name);
  };
  const logHas = async (name: string, text: string): Promise<boolean> => (await client.call<string[]>('logs', { name, n: 50 })).some((l) => l.includes(text));

  before(async () => {
    fx = makeWorkspace();
    client = await Client.open(fx.root);
  });
  after(async () => {
    client.close();
    await fx.cleanup();
  });

  test('discovers projects by the dev-run contract and names them without the shared prefix', async () => {
    const s = await client.call<StatusView>('status');
    assert.deepEqual(s.projects.map((p) => p.name), ['api', 'mobile', 'web']);
    assert.equal(s.projects.find((p) => p.name === 'mobile')?.reload, true);
    assert.equal(s.projects.find((p) => p.name === 'web')?.reload, false);
  });

  test('the file that holds the daemon token can be read only by its owner', { skip: isWindows }, () => {
    // On a shared server another account could otherwise read the token and drive this person's daemon (#267).
    assert.equal(statSync(workspacePaths(fx.root).daemonInfo).mode & 0o777, 0o600);
  });

  test('the terminal works with the local web stopped, and the web does not change what the engine reports', async () => {
    assert.equal((await client.call<{ running: boolean }>('webInfo')).running, false, 'the web is off until asked for');
    const before = (await client.call<StatusView>('status')).projects.map((p) => p.name);
    assert.deepEqual(before, ['api', 'mobile', 'web'], 'the engine reports projects with no web');
    const up = await client.call<{ running: boolean }>('webStart', {});
    assert.equal(up.running, true);
    await client.call('webStop');
    assert.equal((await client.call<{ running: boolean }>('webInfo')).running, false);
    assert.deepEqual((await client.call<StatusView>('status')).projects.map((p) => p.name), before);
  });

  test('a start that never ran is kept as a failed run whose log says why', async () => {
    await client.call('startFailed', { project: 'api', lines: ['port 8080 is taken', 'api asks "which device"'] });
    const e = await entry('api');
    assert.deepEqual([e?.state, e?.exitCode, e?.note], ['exited', 1, 'port 8080 is taken']);
    assert.ok(await logHas('api', 'nothing was started'));
    assert.ok(await logHas('api', 'which device'));
  });

  test('describe reads the task list; links and choices follow the protocol', async () => {
    const d = await client.call<{ tasks: string[]; hasChoices: boolean; hasLinks: boolean }>('describe', { project: 'web' });
    assert.deepEqual(d.tasks, ['test', 'fail', 'lint', 'slow']);
    assert.equal(d.hasChoices, true);
    const ch = await client.call<{ kind: string; param: string; options: { value: string }[] }>('choices', { project: 'web' });
    assert.equal(ch.kind, 'question');
    assert.equal(ch.param, 'device');
    assert.deepEqual(ch.options.map((o) => o.value), ['a', 'b']);
    const links = await client.call<{ label: string; url: string }[]>('links', { project: 'web' });
    assert.deepEqual(links, [{ label: 'Web', url: 'http://localhost:1234' }]);
  });

  test('start runs a service detached, with its output in the log, input from send, and a verified identity', async () => {
    const r = await client.call<{ entry: EntryView }>('start', { project: 'web', extra: opt('flavor', 'qa'), answers: opt('device', 'a'), env: process.env });
    assert.equal(r.entry.state, 'running');
    assert.ok(r.entry.pid && isAlive(r.entry.pid));
    await waitFor(() => logHas('web', 'started device=a flavor=qa'), 'start line in the log');
    await client.call('send', { project: 'web', text: 'hello' });
    await waitFor(() => logHas('web', 'echo: hello'), 'echoed input');
    await waitFor(async () => (await entry('web'))?.verified, 'identity recorded');
    await assert.rejects(client.call('start', { project: 'web', extra: [] }), /already running/);
  });

  test('stop ends the service and every process it started', async () => {
    const childPid = Number(readFileSync(join(fx.dir('acme-web'), 'child.pid'), 'utf8').trim());
    await waitFor(() => isAlive(childPid), 'grandchild alive');
    const pid = (await entry('web'))?.pid as number;
    const out = await client.call<{ name: string; result: string }[]>('stop', { names: ['web'] });
    assert.match(out[0]?.result ?? '', /stopped/);
    assert.equal((await entry('web'))?.state, 'stopped');
    await waitGone(pid, 'service gone');
    await waitGone(childPid, 'grandchild gone');
  });

  test('tasks run as jobs and report their real exit code', async () => {
    await client.call('runTask', { project: 'web', task: 'test', extra: [] });
    const ok = await waitFor(async () => { const e = await entry('web:test'); return e && e.state !== 'running' ? e : null; }, 'test job to end');
    assert.equal(ok.state, 'exited');
    assert.equal(ok.exitCode, 0);
    await client.call('runTask', { project: 'web', task: 'fail', extra: [] });
    const bad = await waitFor(async () => { const e = await entry('web:fail'); return e && e.state !== 'running' ? e : null; }, 'fail job to end');
    assert.equal(bad.exitCode, 3);
    assert.ok(await logHas('web:test', 'running tests'));
  });

  test('log events are pushed to subscribers and honour mute', async () => {
    const seen: string[] = [];
    client.onEvent((e) => { if (e.event === 'log' && e.name === 'api' && !e.muted) seen.push(...e.lines); });
    await client.call('subscribe');
    await client.call('start', { project: 'api', extra: [], env: process.env });
    await waitFor(() => seen.some((l) => l.includes('started')), 'pushed log line');
    await client.call('mute', { names: ['api'], muted: true });
    const before = seen.length;
    await client.call('send', { project: 'api', text: 'muted line' });
    await waitFor(() => logHas('api', 'echo: muted line'), 'muted output still in the log');
    await sleep(900);
    assert.equal(seen.length, before, 'muted output is not pushed');
    await client.call('mute', { names: ['api'], muted: false });
  });

  test('a daemon restart adopts the running service only after verifying it, and stop still works', async () => {
    const before = (await entry('api')) as EntryView;
    assert.equal(before.state, 'running');
    // The shim writes the project's pid a moment after the daemon reports the service running. Restart only once it
    // is recorded: the adoption check below is about a restart of a service whose pid is known.
    await waitFor(async () => (await entry('api'))?.childPid ?? false, 'the project pid recorded by its shim');
    const daemonPid = client.daemonPid;
    client.close();
    process.kill(daemonPid);
    await waitGone(daemonPid, 'daemon gone');
    assert.ok(isAlive(before.pid as number), 'the service survives its daemon');

    client = await Client.open(fx.root);
    assert.notEqual(client.daemonPid, daemonPid);
    const after = (await entry('api')) as EntryView;
    assert.equal(after.state, 'running');
    assert.equal(after.owned, false, 'adopted, not owned');
    assert.equal(after.verified, true);
    assert.ok(after.childPid, 'the project pid is known');
    await client.call('send', { project: 'api', text: 'after restart' });
    await waitFor(() => logHas('api', 'echo: after restart'), 'input to an adopted service');
    await client.call('stop', { names: ['api'] });
    await waitGone(before.pid as number, 'adopted service stopped');
    assert.equal((await entry('api'))?.state, 'stopped');
  });

  test('a job that ends while no daemon is running keeps its real exit code', async () => {
    await client.call('runTask', { project: 'web', task: 'slow', extra: [] });
    // Under load a fixed wait was too short for the job to start, or to end, before the daemon came back (W-19). Wait
    // for the job's own process instead: running before the daemon goes, gone before it returns.
    const job = await waitFor(async () => { const e = await entry('web:slow'); return e?.state === 'running' && e.pid ? e : false; }, 'the job running');
    const daemonPid = client.daemonPid;
    client.close();
    process.kill(daemonPid);
    await waitGone(daemonPid, 'daemon gone');
    await waitGone(job.pid as number, 'the job ended with no daemon', 30000);
    client = await Client.open(fx.root);
    const e = (await entry('web:slow')) as EntryView;
    assert.equal(e.state, 'exited');
    assert.equal(e.exitCode, 5);
    assert.match(e.note ?? '', /no daemon/);
  });

  test('a recorded pid that is not the process onecrew started is never reported running', async () => {
    const paths = workspacePaths(fx.root);
    const daemonPid = client.daemonPid;
    await client.call('shutdown', { stopServices: true });
    client.close();
    // The daemon writes its state on the way out; editing the file before it is gone could be overwritten.
    await waitGone(daemonPid, 'daemon gone');
    const saved = JSON.parse(readFileSync(paths.state, 'utf8')) as { entries: Record<string, unknown>[] };
    // Pretend `web` was running as the test process itself: the pid is alive, but start time and command line are wrong.
    saved.entries = saved.entries.filter((e) => e.name !== 'web');
    saved.entries.push({
      name: 'web', kind: 'service', project: 'web', state: 'running', pid: process.pid, startedAt: Date.now(), exitCode: null, owned: true,
      verified: true, muted: false, answers: [], dir: fx.dir('acme-web'), logFile: join(paths.logs, 'web.log'),
      marker: join(fx.dir('acme-web'), runnerName).toLowerCase(), created: '2020-01-01T00:00:00.000Z', command: 'x',
    });
    writeFileSync(paths.state, JSON.stringify(saved));
    client = await Client.open(fx.root);
    const e = (await entry('web')) as EntryView;
    assert.equal(e.state, 'lost');
    assert.equal(e.verified, false);
    assert.match(e.note ?? '', /reused|not found/);
  });

  test('cleanup reports processes onecrew did not start and only kills them when confirmed', async () => {
    const script = join(fx.dir('acme-mobile'), runnerName);
    const stray = isWindows
      ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-File', script, '-Inside'], { windowsHide: true, stdio: 'ignore' })
      : spawn('bash', [script, '--inside'], { stdio: 'ignore' });
    const pid = stray.pid as number;
    const found = await waitFor(async () => {
      const r = await client.call<{ leftovers: { pid: number; kind: string }[]; killed: number[] }>('cleanup', { confirm: false });
      return r.leftovers.some((l) => l.pid === pid) ? r : null;
    }, 'stray process listed');
    assert.deepEqual(found.killed, []);
    assert.ok(isAlive(pid), 'listing does not kill');
    const done = await client.call<{ killed: number[] }>('cleanup', { confirm: true });
    assert.ok(done.killed.includes(pid));
    await waitGone(pid, 'stray stopped');
  });

  test('config set, get and unset persist and reshape defaults', async () => {
    await client.call('config', { action: 'set', key: 'defaultProjects', value: 'web, api' });
    assert.deepEqual((await client.call<StatusView>('status')).defaultProjects, ['web', 'api']);
    await client.call('config', { action: 'set', key: 'reloadKeys.web', value: 'r,R' });
    assert.equal((await client.call<StatusView>('status')).projects.find((p) => p.name === 'web')?.reload, true);
    await assert.rejects(client.call('config', { action: 'set', key: 'bogus', value: '1' }), /unknown setting/);
    await client.call('config', { action: 'unset', key: 'defaultProjects' });
    assert.equal((await client.call<StatusView>('status')).defaultProjects.length, 3);
    await client.call('config', { action: 'set', key: 'agent', value: 'cli' });
    assert.deepEqual(await client.call('config', { action: 'get', key: 'agent' }), { provider: 'claude', auth: 'cli' });
    await assert.rejects(client.call('config', { action: 'set', key: 'agent', value: 'sk-ant-something' }), /agent is <provider>/);
    await client.call('config', { action: 'set', key: 'agent', value: 'chatgpt' });
    assert.deepEqual(await client.call('config', { action: 'get', key: 'agent' }), { provider: 'codex', auth: 'cli' }, 'a provider keeps the auth');
    await client.call('config', { action: 'set', key: 'agent', value: 'gemini:apikey' });
    assert.deepEqual(await client.call('config', { action: 'get', key: 'agent' }), { provider: 'gemini', auth: 'apikey' });
  });

  test('the repository engine is served over the same socket, under the names the command line uses', async () => {
    const added = await client.call<{ id: string }>('work.add', { title: 'From the console', who: { session: 's-rpc', agent: 'human' } });
    assert.equal(added.id, 'W-1');
    const next = await client.call<{ item: { id: string } | null }>('work.next', { who: { session: 's-rpc' } });
    assert.equal(next.item?.id, 'W-1');
    const check = await client.call<{ installed: boolean }>('standards.check', { tier: 'fast' });
    assert.equal(check.installed, false, 'no kit here: reported as not installed, never as passed');
    await assert.rejects(client.call('git.status'), /not a git repository/);
  });
  test('start all skips what is already running and reports it, rather than failing', async () => {
    await client.call('start', { project: 'api', extra: [], env: process.env });
    await waitFor(async () => (await entry('api'))?.state === 'running', 'api running');
    const said: string[] = [];
    const ctx = { client, out: (t: string) => { said.push(t); }, interactive: false, json: false, ask: async () => 'a' };
    await execute('start all', ctx);
    assert.ok(said.some((t) => t.includes('already running: api')), said.join(' | '));
    assert.equal((await entry('web'))?.state, 'running');
    await client.call('stop', { names: ['api', 'web', 'mobile'] });

    said.length = 0;
    await execute('start web', { ...ctx, ask: async () => 'nonsense' });
    assert.ok(said.some((t) => t.includes('skipped web: no valid answer')), 'an answer that never becomes valid ends the question');
  });
  test('start, stop and restart take several targets in one command', async () => {
    const said: string[] = [];
    const ctx = { client, out: (t: string) => { said.push(t); }, interactive: false, json: false, ask: async () => 'a' };
    await execute('start web api', ctx);
    await waitFor(async () => (await entry('web'))?.state === 'running' && (await entry('api'))?.state === 'running', 'web and api running');
    await execute('stop web api', ctx);
    await waitFor(async () => (await entry('web'))?.state !== 'running' && (await entry('api'))?.state !== 'running', 'web and api stopped');
    await execute('restart web api', ctx);
    await waitFor(async () => (await entry('web'))?.state === 'running' && (await entry('api'))?.state === 'running', 'web and api restarted');
    await client.call('stop', { names: ['web', 'api'] });
  });
  test('auto-start on open is a first-open behavior, not something a returning user gets again', async () => {
    const s0 = await client.call<{ autoStartOnOpen: boolean }>('status');
    if (s0.autoStartOnOpen) {
      // A fresh daemon: the first open may start projects; once one was started, a returning open does not.
      await client.call('start', { project: 'web', extra: [], env: process.env });
      await waitFor(async () => (await entry('web'))?.state === 'running', 'web running');
      await client.call('stop', { names: ['web'] });
    }
    const s = await client.call<{ autoStartOnOpen: boolean }>('status');
    assert.equal(s.autoStartOnOpen, false, 'reopening the deck or console does not auto-start again');
  });
  test('a change in the terminal shows in the web, and a change in the web shows in the terminal', async () => {
    await client.call('stop', { names: ['api'] });
    const up = await client.call<{ url: string; port: number }>('webStart', {});
    const base = `http://127.0.0.1:${up.port}`;
    try {
      const login = await fetch(up.url, { redirect: 'manual' });
      await login.arrayBuffer();
      const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const get = async <T>(path: string): Promise<T> => (await fetch(base + path, { headers: { cookie } })).json() as Promise<T>;
      const webEntry = async () => (await get<StatusView>('/api/status')).entries.find((e) => e.name === 'api');
      const { csrf } = await get<{ csrf: string }>('/api/session');
      let n = 0;
      const act = async (name: string, body: object) => {
        const r = await fetch(`${base}/api/action/${name}`, {
          method: 'POST',
          headers: { cookie, origin: base, 'x-onecrew-csrf': csrf, 'content-type': 'application/json', 'idempotency-key': `parity-${Date.now()}-${n++}` },
          body: JSON.stringify(body),
        });
        await r.arrayBuffer();
        return r.status;
      };

      // terminal changes, web reads
      assert.notEqual((await webEntry())?.state, 'running');
      await client.call('start', { project: 'api', extra: [], env: process.env });
      await waitFor(async () => (await webEntry())?.state === 'running', 'the web shows what the terminal started');
      const jobs = await get<{ entries: { id: string }[] }>('/api/jobs');
      assert.ok(jobs.entries.some((e) => e.id === 'process:api'), 'the web lists the process the terminal started, by the same id');
      assert.ok((await get<{ commands: unknown[] }>('/api/commands')).commands.length > 30, 'the command search answers');

      // web changes, terminal reads
      assert.equal(await act('stop', { names: ['api'] }), 409, 'a stop without confirm is refused');
      assert.equal((await entry('api'))?.state, 'running', 'and changed nothing');
      assert.equal(await act('stop', { names: ['api'], confirm: true }), 200);
      assert.notEqual((await entry('api'))?.state, 'running', 'the terminal sees what the web stopped');
      assert.equal(await act('start', { project: 'api' }), 200);
      await waitFor(async () => (await entry('api'))?.state === 'running', 'the terminal sees what the web started');

      // Restart and logs, as the Projects page uses them: the same supervisor calls, restart confirmed like a stop.
      const before = (await entry('api'))?.pid;
      assert.equal(await act('restart', { project: 'api' }), 409, 'a restart without confirm is refused');
      assert.equal((await entry('api'))?.pid, before, 'and changed nothing');
      assert.equal(await act('restart', { project: 'api', confirm: true }), 200);
      await waitFor(async () => { const e = await entry('api'); return e?.state === 'running' && e.pid !== before; }, 'the terminal sees the process the web restarted');
      await waitFor(() => logHas('api', 'started'), 'api printed after the restart');
      // The log only grows, so the web, read second, holds every line the terminal read, in order.
      const seen = await client.call<string[]>('logs', { name: 'api', n: 5000 });
      const logs = await get<{ lines: string[] }>('/api/logs?name=api&n=5000');
      assert.ok(seen.length > 0 && seen.every((l, i) => logs.lines[i] === l), 'the web reads the lines the terminal reads');
      assert.equal((await fetch(`${base}/api/logs?name=api&n=0`, { headers: { cookie } })).status >= 400, true, 'a bad line count is refused');

      // Settings, as the Settings page uses them: the web sets what `config` reads, and reads what `config` set.
      assert.equal(await act('settings-set', { key: 'checkCommand', value: 'npm test' }), 200);
      assert.equal(await client.call('config', { action: 'get', key: 'checkCommand' }), 'npm test', 'the terminal reads the setting the web saved');
      await client.call('config', { action: 'set', key: 'checkCommand', value: 'npm run check' });
      assert.equal((await get<{ settings: Record<string, unknown> }>('/api/settings')).settings.checkCommand, 'npm run check', 'the web reads the setting the terminal saved');
      assert.equal(await act('settings-set', { key: 'checkCommand', value: '' }), 200);
      assert.equal(await client.call('config', { action: 'get', key: 'checkCommand' }), null, 'an empty value on the web is config unset');
    } finally {
      await client.call('stop', { names: ['api'] });
      await client.call('webStop');
    }
  });
  test('with the web server stopped the terminal still starts, stops and reports a project', async () => {
    const up = await client.call<{ port: number }>('webStart', {});
    await client.call('webStop');
    await assert.rejects(fetch(`http://127.0.0.1:${up.port}/`), 'the web server is gone');
    await client.call('start', { project: 'api', extra: [], env: process.env });
    await waitFor(async () => (await entry('api'))?.state === 'running', 'api running');
    await client.call('stop', { names: ['api'] });
    assert.notEqual((await entry('api'))?.state, 'running');
  });
  test('one list shows a job, a process and a schedule once each, with stable ids, and each can be stopped', async () => {
    writeSchedule(repoRoot(fx.root), { version: 1, jobs: [{ id: 'nightly', check: 'command', run: 'echo hi', at: 'daily 03:00' }] });
    await client.call('stop', { names: ['api'] });
    await client.call('start', { project: 'api', extra: [], env: process.env });
    await client.call('runTask', { project: 'web', task: 'slow', extra: [] });
    const said: string[] = [];
    const ctx = { client, out: (t: string) => { said.push(t); }, interactive: false, json: true, ask: async () => 'a' };
    const read = async (): Promise<BackgroundEntry[]> => { said.length = 0; await execute('jobs --json', ctx); return JSON.parse(said.join('')) as BackgroundEntry[]; };
    try {
      await waitFor(async () => (await entry('web:slow'))?.state === 'running' && (await entry('api'))?.state === 'running', 'job and process running');
      const first = await read();
      for (const id of ['job:web:slow', 'process:api', 'schedule:nightly']) assert.equal(first.filter((e) => e.id === id).length, 1, `${id} appears once`);
      assert.equal(first.find((e) => e.id === 'schedule:nightly')?.state, 'scheduled');
      assert.deepEqual((await read()).map((e) => e.id), first.map((e) => e.id), 'ids are stable across reads');
      assert.ok(first.every((e) => /^(job|process|schedule):/.test(e.id)));

      await execute('jobs stop job:web:slow', ctx);
      await execute('jobs stop process:api', ctx);
      await execute('jobs stop schedule:nightly', ctx);
      const after = await read();
      assert.notEqual(after.find((e) => e.id === 'job:web:slow')?.state, 'running');
      assert.equal(after.find((e) => e.id === 'process:api')?.state, 'stopped');
      assert.equal(after.find((e) => e.id === 'schedule:nightly')?.state, 'stopped');
      await assert.rejects(() => execute('jobs stop job:nope', ctx), /no background entry/);
    } finally {
      await client.call('stop', { names: ['api', 'web:slow'] });
    }
  });
  test('the engine watch records a secret printed to a log, and records nothing while paused', async () => {
    const file = join(workspacePaths(fx.root).dir, 'watch.json');
    const secret = 'sk-' + 'q1w2e3r4t5y6u7i8o9p0a1s2';
    await client.call('stop', { names: ['api'] });
    await client.call('start', { project: 'api', extra: [], env: process.env });
    try {
      await waitFor(() => logHas('api', 'started'), 'api started');
      await client.call('send', { project: 'api', text: `the key is ${secret}` });
      await waitFor(() => logHas('api', secret), 'the secret reached the log');
      const first = await client.call<{ added: number; paused: boolean }>('watchScan');
      assert.equal(first.added, 1);
      const rec = loadWatch(file);
      assert.equal(rec.findings.length, 1);
      assert.equal(rec.findings[0]!.kind, 'security');
      assert.ok(!readFileSync(file, 'utf8').includes(secret), 'the record names the line, not the secret');
      saveWatch(file, { ...rec, paused: true, findings: [] });
      const paused = await client.call<{ added: number; paused: boolean }>('watchScan');
      assert.deepEqual(paused, { added: 0, paused: true });
      assert.equal(loadWatch(file).findings.length, 0, 'a paused watch records nothing');
    } finally {
      saveWatch(file, { ...loadWatch(file), paused: false, findings: [] });
      await client.call('stop', { names: ['api'] });
    }
  });
});
