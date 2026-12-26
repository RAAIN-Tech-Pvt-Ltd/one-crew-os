import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureStdout } from './helpers.ts';

const home = mkdtempSync(join(tmpdir(), 'crew-deck-keys-'));
process.env.ONECREW_HOME = home;
const { runDash } = await import('../src/ui/dash.ts');

const root = mkdtempSync(join(tmpdir(), 'crew-deck-keys-root-'));
const status = { root, git: { branch: 'main', ahead: 0, behind: 0, total: 0 }, repos: [], projects: [], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, version: 'test' } };

test('in an agent tab Escape closes the command list first, then the tab; adding an account stays on the tab and ends when it is left', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const press = async (key: Record<string, unknown>, str?: string) => { written.length = 0; process.stdin.emit('keypress', str, key); await wait(); return written.join(''); };
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); return written.join(''); };
  try {
    const done = runDash({ root, call: async () => status, onEvent: () => () => undefined } as never, { run: async () => undefined, agents: [{ id: 'claude', provider: 'claude' }] });
    await wait();
    await type('tab agents');
    written.length = 0;
    for (const c of '/') process.stdin.emit('keypress', c, { name: c });
    await wait();
    assert.match(written.join(''), /\/help|\/model|\/clear/, 'the command list is open');
    const afterEscape = await press({ name: 'escape' });
    assert.match(afterEscape, /Ask Claude anything/, 'Escape closed the list and left the tab open');
    assert.doesNotMatch(await press({ name: 'escape' }), /Ask Claude anything/, 'a second Escape leaves the tab');

    await type('tab agents');
    const asking = await type('/account add');
    assert.match(asking, /provider number or name/, 'the question is asked');
    assert.match(asking, /Which provider\?[\s\S]*Claude Code/, 'with its choices in view, on the agents tab');
    await press({ ctrl: true, name: 'right' });
    await press({ ctrl: true, name: 'left' });
    const again = await type('tab agents');
    assert.doesNotMatch(again, /provider number or name/, 'leaving the tab ended the question');
    await press({ name: 'escape' });
    await press({ name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});

/** The screen's rows by number, with colours taken out. */
const rows = (out: string): Map<number, string> => {
  const m = new Map<number, string>();
  for (const x of out.replace(/\u001b\[[\d;]*m/g, '').matchAll(/\u001b\[(\d+);1H([^\u001b]*)/g)) m.set(Number(x[1]), x[2]!);
  return m;
};

test('after an add-account question on the agents tab, a click on a template group or button opens it instead of filling the input', async () => {
  const written: string[] = [];
  const release = captureStdout(written);
  const wait = () => new Promise((r) => setTimeout(r, 250));
  const type = async (line: string) => { written.length = 0; for (const c of line) process.stdin.emit('keypress', c, { name: c }); process.stdin.emit('keypress', '\r', { name: 'return' }); await wait(); return written.join(''); };
  const click = async (row: number, col: number) => { written.length = 0; process.stdin.emit('data', Buffer.from(`\u001b[<0;${col};${row}M\u001b[<0;${col};${row}m`)); await wait(); return written.join(''); };
  const ran: string[] = [];
  try {
    const done = runDash({ root, call: async () => status, onEvent: () => () => undefined } as never, { run: async (c: string) => { ran.push(c); }, agents: [{ id: 'claude', provider: 'claude' }] } as never);
    await wait();
    await type('tab agents');
    assert.match(await type('/account add'), /provider number or name/);
    process.stdin.emit('keypress', undefined, { ctrl: true, name: 'left' });
    await wait();
    const screen = rows(await type('tab templates fixes'));
    const [chipRow, chips] = [...screen].find(([, t]) => /\[ Fixes \]│ +Upkeep/.test(t))!;
    const groupClick = rows(await click(chipRow, chips.indexOf('Research') + 2));
    assert.ok([...groupClick.values()].some((t) => /\[ Research \]/.test(t)), 'the Research group opened');
    assert.ok(![...groupClick.values()].some((t) => /│ > tab templates/.test(t)), 'the command did not go into the input');
    const [showRow, buttons] = [...groupClick].find(([, t]) => /\[ Show everything \]/.test(t))!;
    ran.length = 0;
    const shown = rows(await click(showRow, buttons.indexOf('Show everything') + 2));
    assert.ok(ran.some((c) => /^schedule template show \S+$/.test(c)), `Show everything ran: ${ran.join(' | ')}`);
    assert.ok(![...shown.values()].some((t) => /│ > schedule template show/.test(t)), 'the command did not go into the input');
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    process.stdin.emit('keypress', undefined, { name: 'escape' });
    await done;
  } finally { release(); process.stdin.pause(); }
});
