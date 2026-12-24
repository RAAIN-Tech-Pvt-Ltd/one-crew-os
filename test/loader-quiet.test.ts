import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Client } from '../src/core/daemon/client.ts';
import { runConsole } from '../src/ui/repl.ts';
import { splash } from '../src/ui/splash.ts';

test('nothing writes over the loading screen while the deck is opening', async () => {
  let emit: (e: unknown) => void = () => undefined;
  const client = {
    root: process.cwd(),
    onEvent: (f: (e: unknown) => void) => { emit = f; return () => undefined; },
    onClose: () => undefined,
    // Projects starting by themselves print while the loading screen is still up.
    call: async (method: string) => {
      if (method === 'initialAutoStart') { emit({ event: 'log', name: 'api', lines: ['listening on 5320'] }); return new Promise(() => undefined); }
      return { projects: [], entries: [] };
    },
  } as unknown as Client;
  const real = process.stdout.write.bind(process.stdout);
  let written = '';
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => { if (typeof chunk === 'string' && chunk.includes('listening on')) { written += chunk; return true; } return (real as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof process.stdout.write;
  try {
    void runConsole(client, { autoDash: true, openDeck: true });
    await new Promise((r) => setTimeout(r, 400));
  } finally { process.stdout.write = real; }
  assert.equal(written, '');
});

test('a terminal resized while loading is drawn again from nothing', async () => {
  let written = '';
  const out = { isTTY: true, columns: 80, rows: 24, write: (t: string) => { written += t; return true; } };
  const down = splash(out as unknown as NodeJS.WriteStream);
  written = '';
  out.rows = 40;
  await new Promise((r) => setTimeout(r, 250));
  down();
  assert.ok(written.startsWith('\u001b[2J'), 'cleared before the first frame at the new size');
});
