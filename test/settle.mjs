// Loaded before every test file. On Windows, Node.js can crash with 0xC0000409 when a process ends while the sockets of a
// request are still closing, and a file whose tests all passed then counts as failed. It waits; it hides no result.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

if (process.platform === 'win32' && process.env.NODE_TEST_CONTEXT) after(() => new Promise((done) => { setTimeout(done, 300); }));

// What a test file leaves in the temporary folder goes when its process ends: each file gets a folder of its own there.
if (process.env.NODE_TEST_CONTEXT) {
  const own = mkdtempSync(join(tmpdir(), 'oc-test-'));
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = own;
  process.on('exit', () => { try { rmSync(own, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a process of the test still holds a file in it */ } });
}
