/**
 * The deck as a terminal sees it: the real program in a real pseudo-terminal, its output read by a terminal
 * emulator, and what a terminal sends for a click, the wheel, a drag and a resize typed back byte by byte. What a person
 * still has to look at in each terminal is in .docs/terminal-matrix.md.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadShellDeps, release } from '../src/core/shell/pty.ts';

const ESC = '\u001b', CLI = join(import.meta.dirname, '..', 'bin', 'onecrew.js');
const deps = await loadShellDeps();
/** Windows' own console keeps the second screen to itself and passes on the rest, so only there it cannot be seen from outside. */
const screenSeen = process.platform !== 'win32';
const skip = typeof deps === 'string' && `no terminal here: ${deps}`;

/** A mouse report as xterm, VTE, iTerm2 and Windows Terminal send it: press `M`, release `m`, columns and rows from 1. */
const sgr = (button: number, x: number, y: number, up = false): string => `${ESC}[<${button};${x};${y}${up ? 'm' : 'M'}`;

test('a click, the wheel, a drag, a resize and leaving work through a real terminal', { skip, timeout: 120_000 }, async () => {
  if (typeof deps === 'string') return;
  const work = mkdtempSync(join(tmpdir(), 'crew-terminal-')), root = join(work, 'shop'), env = { ...process.env, ONECREW_HOME: join(work, 'home'), ONECREW_MOUSE: '1', ONECREW_LOGO: 'text', NO_COLOR: '' };
  mkdirSync(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', private: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
  let close = (): void => undefined;
  try {
    assert.equal(cli('setup', '--yes').status, 0);
    const term = new deps.Terminal({ cols: 110, rows: 30, allowProposedApi: true }) as unknown as import('@xterm/headless').Terminal;
    const pty = deps.spawn(process.execPath, [CLI, 'deck'], { name: 'xterm-256color', cols: 110, rows: 30, cwd: root, env });
    let raw = '', ended = false;
    pty.onData((d) => { raw += d; term.write(d); });
    pty.onExit(() => { ended = true; });
    // Also when a check fails: an open terminal keeps this process, and with it the whole run, from ending.
    close = () => release(pty, ended);
    const rows = (): string[] => Array.from({ length: term.rows }, (_, y) => term.buffer.active.getLine(term.buffer.active.viewportY + y)?.translateToString(true) ?? '');
    const until = async (what: string, ok: () => boolean): Promise<void> => {
      for (const end = Date.now() + 25_000; !ok();) {
        assert.ok(Date.now() < end && !ended, `${what}\n${rows().join('\n')}`);
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    /** Where a word stands, as a terminal reports it. */
    const at = (word: string): [number, number] => { const y = rows().findIndex((r) => r.includes(word)); assert.ok(y >= 0, `${word} is not on the screen\n${rows().join('\n')}`); return [rows()[y]!.indexOf(word) + 2, y + 1]; };
    const click = (word: string): void => { const [x, y] = at(word); pty.write(sgr(0, x, y) + sgr(0, x, y, true)); };

    await until('the deck opens on its own screen and asks for the mouse', () => rows().some((r) => r.includes('Settings')) && (!screenSeen || term.buffer.active.type === 'alternate') && term.modes.mouseTrackingMode === 'drag');

    click('Settings');
    await until('a click on a place opens it', () => rows().some((r) => /General.*Connections.*Models/.test(r)));

    pty.write('help\r');
    await until('help fills the page', () => rows().filter((r) => r.length > 30).length > 15);
    const top = rows().join('\n');
    // Windows and a busy computer hand over the escape and the rest of a report in two reads.
    pty.write(ESC); pty.write(sgr(65, 60, 15).slice(1)); for (let i = 0; i < 5; i++) pty.write(sgr(65, 60, 15));
    await until('the wheel moves the page', () => rows().join('\n') !== top);
    assert.doesNotMatch(rows().join('\n'), /\[<|65;60;15/, 'a mouse report is never typed into the input');

    // The page moves once for each turn of the wheel, so the word to drag over is chosen when it stands still.
    let seen = '', since = Date.now();
    await until('the page stands still', () => { const now = rows().join('\n'); if (now !== seen) { seen = now; since = Date.now(); } return Date.now() - since > 500; });
    const before = raw.length, y = rows().findIndex((r, i) => i > 4 && /\w{4,} \w{3,}/.test(r.slice(30))) + 1;
    const line = rows()[y - 1]!, from = 30 + line.slice(30).search(/\w{4,}/) + 1, wanted = line.slice(from - 1, from + 7).trimEnd();
    pty.write(sgr(0, from, y)); pty.write(sgr(32, from + 4, y)); pty.write(sgr(32, from + 7, y)); pty.write(sgr(0, from + 7, y, true));
    const copied = (): string | undefined => { const m = new RegExp(`${ESC}\\]52;c;([A-Za-z0-9+/=]+)\\u0007`).exec(raw.slice(before)); return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : undefined; };
    await until('a drag asks the terminal to copy', () => copied() !== undefined);
    assert.equal(copied(), wanted);

    term.resize(80, 24); pty.resize(80, 24);
    await until('the screen is drawn again for the new size', () => rows().some((r) => /Inbox.*Agents.*Work/.test(r)));
    assert.ok(rows().every((r) => r.length <= 80));

    pty.write('quit\r');
    await until('leaving gives the terminal back', () => term.buffer.active.type === 'normal' && term.modes.mouseTrackingMode === 'none');
    assert.ok(raw.lastIndexOf(`${ESC}[?25h`) > raw.lastIndexOf(`${ESC}[?25l`), 'the cursor is shown');
    assert.equal(term.modes.bracketedPasteMode, false);
    assert.equal(term.modes.wraparoundMode, true);
  } finally {
    close();
    cli('down'); cli('daemon', 'stop');
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
