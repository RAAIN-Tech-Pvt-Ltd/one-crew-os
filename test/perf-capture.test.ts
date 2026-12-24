// A real browser loads a local fixture page; the evidence files, their hashes and the agent prompt are checked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ADVISORY, NO_BROWSER, analysisPrompt, analyze, capture, findBrowser, largestTasks, slowest, type CaptureResult } from '../src/core/perf/capture.ts';

const browser = findBrowser();
const PAGE = '<!doctype html><title>fixture</title><h1>Hello</h1><script src="/slow.js"></script><script>const t=Date.now();while(Date.now()-t<200){} console.error("fixture error");</script>';

async function serve(): Promise<{ url: string; close: () => void }> {
  const srv = createServer((req, res) => {
    if (req.url === '/slow.js') setTimeout(() => { res.setHeader('content-type', 'text/javascript'); res.end('1'); }, 1500);
    else { res.setHeader('content-type', 'text/html'); res.end(PAGE); }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/`, close: () => srv.close() };
}

test('a browser is found by the environment or the usual places, and its absence is explained', () => {
  assert.equal(findBrowser({ ONECREW_BROWSER: '/x/chrome' }, 'linux', (p) => p === '/x/chrome'), '/x/chrome');
  assert.equal(findBrowser({ ONECREW_BROWSER: '/missing' }, 'linux', () => false), null, 'a named browser that is not there is not silently replaced');
  assert.equal(findBrowser({}, 'darwin', (p) => p.includes('Google Chrome')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(findBrowser({}, 'win32', () => false), null);
  assert.match(NO_BROWSER, /ONECREW_BROWSER/);
});

test('the slowest requests and the largest main-thread tasks are read from the records', () => {
  const s = slowest([{ id: '1', url: 'a', start: 1, end: 1.5, status: 200 }, { id: '2', url: 'b', start: 1, end: 3, status: 200 }, { id: '3', url: 'never', start: 1 }]);
  assert.deepEqual(s.map((r) => [r.url, r.ms]), [['b', 2000], ['a', 500]]);
  const t = largestTasks({ traceEvents: [{ name: 'RunTask', ph: 'X', dur: 5000, ts: 1000 }, { name: 'RunTask', ph: 'X', dur: 90000, ts: 2000 }, { name: 'Other', ph: 'X', dur: 999999 }] });
  assert.deepEqual(t.map((x) => x.ms), [90, 5]);
});

test('a capture of a local page records metrics and a trace, with each artifact’s path and hash', { skip: browser ? false : 'no Chrome, Chromium or Edge on this machine, so nothing was captured' }, async () => {
  const page = await serve();
  const out = mkdtempSync(join(tmpdir(), 'crew-perf-'));
  try {
    const r = await capture({ url: page.url, out, browser: browser! });
    const names = r.artifacts.map((a) => a.name).sort();
    assert.deepEqual(names, ['console.json', 'metrics.json', 'network.json', 'screenshot.png', 'trace.json']);
    for (const a of r.artifacts) {
      assert.equal(createHash('sha256').update(readFileSync(a.path)).digest('hex'), a.sha256, `${a.name}: the recorded hash matches the file`);
      assert.ok(a.path.startsWith(out) && a.bytes > 0);
    }
    const saved = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')) as CaptureResult;
    assert.deepEqual(saved.artifacts.map((a) => [a.name, a.sha256]), r.artifacts.map((a) => [a.name, a.sha256]), 'result.json carries the same paths and hashes');
    assert.ok(Object.keys(JSON.parse(readFileSync(join(out, 'metrics.json'), 'utf8')) as object).includes('JSHeapUsedSize'), 'metrics were recorded');
    assert.ok(((JSON.parse(readFileSync(join(out, 'trace.json'), 'utf8')) as { traceEvents: unknown[] }).traceEvents).length > 100, 'the trace has events');
    assert.ok(r.summary.slowestRequests[0]!.url.endsWith('/slow.js') && r.summary.slowestRequests[0]!.ms >= 1400, 'the delayed script is the slowest request');
    assert.ok(r.summary.largestTasks[0]!.ms >= 150, 'the 200 ms busy loop shows as a long task');
    assert.ok(r.summary.consoleErrors >= 1);
    assert.equal(r.note, ADVISORY);
    assert.equal(readFileSync(join(out, 'screenshot.png')).subarray(1, 4).toString(), 'PNG');

    // hand the evidence to an agent: the prompt names every artifact path, and the answer is stored beside it as advisory
    let seen = '';
    const done = await analyze(out, async (prompt) => { seen = prompt; return 'The delayed script blocks rendering.'; });
    for (const a of r.artifacts) assert.ok(seen.includes(a.path), `the prompt names ${a.name}`);
    assert.match(seen, /\/slow\.js/);
    assert.equal(seen, analysisPrompt(r));
    assert.match(readFileSync(done.path, 'utf8'), /Advisory: this reading[\s\S]*The delayed script blocks rendering\./);
    // evidence changed after the capture is refused
    writeFileSync(join(out, 'metrics.json'), '{"tampered":1}');
    await assert.rejects(() => analyze(out, async () => 'x'), /changed since it was captured/);
  } finally { page.close(); rmSync(out, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
});
