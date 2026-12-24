// Loaded before every test file. On Windows, Node.js can crash with 0xC0000409 when a process ends while the sockets of a
// request are still closing, and a file whose tests all passed then counts as failed. It waits; it hides no result.
import { after } from 'node:test';

if (process.platform === 'win32' && process.env.NODE_TEST_CONTEXT) after(() => new Promise((done) => { setTimeout(done, 300); }));
