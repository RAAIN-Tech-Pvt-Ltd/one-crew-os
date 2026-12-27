#!/usr/bin/env node
/**
 * Pictures of every terminal screen, taken the way a person sees them, and checks a person would otherwise do by eye.
 *
 * Each scene starts `onecrew` in a real pseudo-terminal (node-pty) on a fixture workspace with its own data folder,
 * types its keys, replays what the program printed in a terminal emulator (@xterm/headless), and writes an SVG of the
 * screen with a text copy beside it. The checks run on the emulator's cells, not on the program's strings: text that
 * runs past the right edge, a value that leaked as `undefined`, `NaN` or `[object Object]`, an escape code printed as
 * text, and a screen that is empty or reports an internal error.
 *
 *   node scripts/test/ui-shots.mjs [--out build/ui-shots] [--only <scene,...>] [--list]
 *
 * Exit 0 when every scene passes its checks, 1 when any fails, 2 when the terminal packages are not installed.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PaneStore } from '../../src/core/agentpane/sessions.ts';
import { readCases } from '../../src/core/qa/cases.ts';
import { keepFindings } from '../../src/core/qa/findings.ts';
import { propose } from '../../src/core/qa/plan.ts';
import { evidenceIn, QaRuns } from '../../src/core/qa/runs.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(ROOT, 'package.json'));
const ESC = '\u001b';

/** What a scene types, and how long it waits after, in milliseconds. `wait` alone waits for the screen to settle. */
const key = (text, wait = 900) => ({ text, wait });
const line = (text, wait = 1600) => ({ text: `${text}\r`, wait });
const alt = (digit, wait = 1100) => ({ text: `${ESC}${digit}`, wait });

/**
 * The screens. `size` is columns x rows; 120x36 is a laptop window and 80x24 the smallest a person is likely to use.
 * `logo` is `image` (the default: a terminal that draws Sixel images, as most current ones do) or `text` (one that
 * cannot, such as macOS Terminal, where the logo is drawn in character cells). `workspace` picks the fixture: `empty`
 * (a repository with nothing set up) or `busy` (three projects, Inbox items).
 */
export const SCENES = [
  { id: 'home-empty', title: 'Home on a new repository', workspace: 'empty', steps: [] },
  { id: 'home-busy', title: 'Home with Inbox items and projects', workspace: 'busy', steps: [] },
  { id: 'home-text-logo', title: 'Home where the terminal cannot draw images', workspace: 'busy', logo: 'text', steps: [] },
  { id: 'home-narrow', title: 'Home in an 80x24 window', workspace: 'busy', size: [80, 24], steps: [] },
  { id: 'roles', title: 'Roles tab', workspace: 'busy', steps: [alt(2)] },
  { id: 'work', title: 'Work tab: projects', workspace: 'busy', steps: [alt(3)] },
  { id: 'settings', title: 'Settings tab', workspace: 'busy', steps: [alt(4)] },
  { id: 'agent', title: 'A conversation with a coding agent', workspace: 'busy', agent: true, size: [150, 42], steps: [line('tab agents', 2500)] },
  { id: 'agent-narrow', title: 'A conversation in an 80x24 window', workspace: 'busy', agent: true, size: [80, 24], steps: [line('tab agents', 2500)] },
  { id: 'agent-menu', title: 'The / menu in a conversation', workspace: 'busy', agent: true, size: [150, 42], steps: [line('tab agents', 2500), key('/m')] },
  { id: 'agent-new', title: 'Choosing the account of a new session', workspace: 'busy', agent: true, size: [150, 42], steps: [line('tab agents', 2500), alt('n')] },
  { id: 'agent-typing', title: 'Several lines typed to an agent', workspace: 'busy', agent: true, size: [120, 36], steps: [line('tab agents', 2500), key(`${ESC}[200~Fix these:\r- the coupon\r- the total${ESC}[201~`), key(`${ESC}[A`), key(' code')] },
  { id: 'agent-away', title: 'Back on a conversation after another place', workspace: 'busy', agent: true, size: [150, 42], steps: [line('tab agents', 2500), alt(1), alt(2, 2000)] },
  { id: 'help', title: 'help', workspace: 'busy', steps: [line('help')] },
  { id: 'help-keys', title: 'help keys', workspace: 'busy', steps: [line('help keys')] },
  { id: 'status', title: 'status', workspace: 'busy', steps: [line('status')] },
  { id: 'inbox', title: 'inbox', workspace: 'busy', steps: [line('inbox')] },
  { id: 'project-tab', title: 'A project tab', workspace: 'busy', steps: [line('use web', 2200)] },
  { id: 'unknown-project', title: 'An unknown project name', workspace: 'busy', steps: [line('use shop-site')] },
  { id: 'unknown-command', title: 'A mistyped command', workspace: 'busy', steps: [line('stauts')] },
  { id: 'search', title: 'Searching commands', workspace: 'busy', steps: [line('/ log')] },
];

function packages() {
  try { return { pty: require('node-pty'), Terminal: require('@xterm/headless').Terminal }; } catch { return null; }
}

function git(cwd, ...args) { execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], { cwd, stdio: 'ignore' }); }

/** A repository the scenes open: `busy` has a web app, an API and a worker, and an Inbox with a few findings. */
export function fixture(kind, base) {
  const root = join(base, kind === 'busy' ? 'acme-shop' : 'new-project');
  const home = join(base, `${kind}-home`);
  mkdirSync(root, { recursive: true }); mkdirSync(home, { recursive: true });
  const pkg = (dir, name, scripts) => { mkdirSync(join(root, dir), { recursive: true }); writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name, private: true, scripts }, null, 2)); };
  pkg('.', kind === 'busy' ? 'acme-shop' : 'new-project', { test: 'node --test' });
  if (kind === 'busy') {
    pkg('apps/web', 'web', { dev: 'node -e "setInterval(()=>{},1e6)"', build: 'node -e ""', test: 'node -e ""' });
    pkg('apps/api', 'api', { dev: 'node -e "setInterval(()=>{},1e6)"', test: 'node -e ""' });
    pkg('apps/worker', 'worker', { start: 'node -e "setInterval(()=>{},1e6)"' });
  }
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'Start the shop');
  if (kind === 'busy') {
    const out = join(base, 'findings.json');
    const f = (subject, kind, severity, title) => ({ subject, kind, severity, title, evidence: [{ source: 'repository', ref: subject }] });
    writeFileSync(out, JSON.stringify({ findings: [
      f('checkout', 'failing-test', 'high', 'The checkout test fails on main since the last merge'),
      f('api/orders', 'missing-docs', 'medium', 'The orders endpoint has no description in the API reference'),
      f('web', 'slow-page', 'low', 'The product page loads 2.1 MB of images on a phone'),
    ] }));
    // Recorded under roles that need no connected service, so the fixture works with nothing signed in.
    const recorded = JSON.parse(readFileSync(out, 'utf8')).findings;
    recorded.forEach((one, i) => {
      const file = join(base, `finding-${i}.json`);
      writeFileSync(file, JSON.stringify({ findings: [one] }));
      run(root, home, ['role', 'record', ['project-manager', 'knowledge-curator', 'ceo'][i], file]);
    });
    qaSample(root, home);
    run(root, home, ['social', 'plan', 'add', 'One tip a week', '--to', 'linkedin:acme,x:acme', '--at', 'weekly tue 09:00', '--search', 'shop']);
  }
  return { root, home };
}

/** Test cases, a run that left its evidence, and a draft, as `onecrew qa` keeps them. */
function qaSample(root, home) {
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  write('.onecrew/qa.json', JSON.stringify({ version: 1, projects: { web: { url: 'http://localhost:3000' } } }, null, 2));
  write('qa/cases/coupon.yaml', 'name: A coupon lowers the total\ntarget: web\nstart: /login\nsteps:\n  - Sign in with the test user\n  - Apply the coupon SAVE5\nexpect:\n  - The total goes from $20 to $15\nchecks:\n  - url: /cart\ntags: [smoke, cart]\n');
  write('qa/cases/wrong-password.yaml', 'name: A wrong password shows an error\ntarget: web\nstart: /login\nsteps:\n  - Type the test user and a wrong password\n  - Press Sign in\nexpect:\n  - An error says the password is wrong\ntags: [auth, smoke]\nsource: issue 12\n');
  const runs = new QaRuns(root, home), { cases } = readCases(root), r = runs.create('tag:smoke', cases, 'schedule', Date.now() - 3_600_000);
  const [good, bad] = r.cases, said = ['The cart is open', 'The total is $15'];
  Object.assign(good, { state: 'passed', how: 'script' });
  good.steps.forEach((s, i) => Object.assign(s, { state: 'done', saw: said[i] }));
  Object.assign(good.expect[0], { met: true, saw: 'The total is $15' });
  Object.assign(good.checks[0], { met: true });
  for (const c of r.cases) {
    mkdirSync(runs.folder(r.id, c.id), { recursive: true });
    for (const n of [1, 2]) copyFileSync(join(ROOT, 'apps', 'onecrew-website', 'assets', 'social-card.png'), runs.folder(r.id, c.id, `step-${n}.png`));
    writeFileSync(runs.folder(r.id, c.id, 'console.log'), 'no messages\n');
    c.evidence = evidenceIn(runs.folder(r.id), c.id);
  }
  Object.assign(bad, { state: 'failed', how: 'agent', reason: 'step 2 did not work: Nothing happens after pressing Sign in' });
  Object.assign(bad.steps[0], { state: 'done', saw: 'Both fields are filled' });
  Object.assign(bad.steps[1], { state: 'failed', saw: 'Nothing happens after pressing Sign in' });
  keepFindings(root, r, cases, { home, now: r.startedAt, repo: 'acme/shop' });
  runs.write(Object.assign(r, { state: 'done', endedAt: r.startedAt + 60_000 }));
  propose(root, 'docs/checkout.md', [{ ...cases[0], id: 'empty-cart', name: 'An empty cart cannot be paid', steps: ['Open the cart', 'Press Pay'], expect: ['A message says the cart is empty'], checks: [], source: 'docs/checkout.md' }], Date.now(), home);
}

/** A connected account and three sessions, one with an answer that has code, a list, a table and steps in it. */
export function agentSample(root, home) {
  mkdirSync(join(home, 'agentops'), { recursive: true });
  writeFileSync(join(home, 'agentops', 'accounts.json'), JSON.stringify(['claude', 'codex'].map((id) => ({ id, provider: id, label: id, enabled: true, auth: 'cli-login', configDir: join(home, `${id}-profile`) }))));
  const store = new PaneStore(root, home), at = Date.now();
  const make = (title, ago, lines, more = {}) => { const s = store.create('claude', 'claude'); store.save({ ...s, title, at: at - ago, ...more }); store.say(s.id, lines); };
  make('Why is the checkout test failing', 86_400_000 * 3, ['', 'you> Why is the checkout test failing', '-- failed: the program ended with code 1']);
  make('Describe the orders\nendpoint \u6ce8\u6587', 3_600_000 * 5, ['', 'you> Describe the orders endpoint', 'It returns the open orders, newest first.', '-- done']);
  make('Apply the coupon before tax', 60_000 * 4, ['', 'you> Apply the coupon before tax and add a test', 'I will look at how the total is worked out first.', '\u2234 The coupon may be taken off after tax', '\u2234 so check the order in total.ts', '\u2630x Find where the coupon is applied', '\u2630~ Take it off before tax', '\u2630- Add a test',
    '> Read apps/web/src/cart/total.ts', '\u23bf1 ok 40', '\u23bf 64 lines', '> Grep applyCoupon', '\u23bf1 ok 90', '\u23bf 3 lines found', '> Edit apps/web/src/cart/total.ts', '±- const net = subtotal + tax - coupon.amount;', '±+ const net = subtotal - coupon.amount;', '\u23bf1 ok 30', '> Bash npm test -- cart', '\u23bf1 ok 8200', '\u23bf 12 passed', '-- tests passed: npm test -- cart',
    '\u2630x Find where the coupon is applied', '\u2630x Take it off before tax', '\u2630x Add a test',
    '## What was wrong', 'The coupon was taken off **after** tax, so `SAVE5` was worth less than $5.', '', '```ts', 'const net = subtotal - coupon.amount;', 'return net + net * TAX_RATE;', '```', '',
    '- The discount now comes off the subtotal.', '- A test covers a coupon *larger* than the subtotal.', '', '\u2063> **Note:** gift cards are ~~free~~ untouched.', '', '| Case | Before | After |', '| --- | --- | --- |', '| $20, SAVE5 | $16.50 | $16.20 |', '| $4, SAVE5 | -$0.60 | $0.00 |', '-- took 48s · 52.1k tokens · $0.21', '-- done'],
  { edits: true, activeModel: 'claude-sonnet', context: { used: 48_000, window: 200_000 } });
}

function run(cwd, home, args) {
  try { execFileSync(process.execPath, [join(ROOT, 'bin', 'onecrew.js'), ...args], { cwd, env: { ...process.env, ONECREW_HOME: home, NO_COLOR: '' }, stdio: 'ignore', timeout: 60_000 }); } catch { /* a scene shows what went wrong */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs one scene and returns the emulator's screen. */
async function shoot(p, scene, ws) {
  const [cols, rows] = scene.size ?? [120, 36];
  const term = new p.Terminal({ cols, rows, allowProposedApi: true });
  const child = p.pty.spawn(process.execPath, [join(ROOT, 'bin', 'onecrew.js')], {
    name: 'xterm-256color', cols, rows, cwd: ws.root,
    env: { ...process.env, ONECREW_HOME: ws.home, TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '3', ONECREW_LOGO: scene.logo ?? 'image' },
  });
  // The emulator cannot draw images, so each Sixel image is noted where the cursor stood and at its size, and the
  // picture draws the logo there; the cells under it are left empty by the program, as in a terminal that draws it.
  const images = new Map();
  let pending = Promise.resolve();
  let held = '';
  const feed = (d) => new Promise((r) => term.write(d, r));
  child.onData((d) => {
    pending = pending.then(async () => {
      let rest = held + d; held = '';
      for (;;) {
        const start = rest.indexOf(`${ESC}P`);
        if (start < 0) { await feed(rest); return; }
        const end = rest.indexOf(`${ESC}\\`, start);
        if (end < 0) { await feed(rest.slice(0, start)); held = rest.slice(start); return; }
        await feed(rest.slice(0, start));
        const size = /q"\d+;\d+;(\d+);(\d+)/.exec(rest.slice(start, end));
        const b = term.buffer.active;
        if (size) images.set(`${b.cursorX},${b.cursorY}`, { x: b.cursorX, y: b.cursorY, width: Number(size[1]), height: Number(size[2]) });
        rest = rest.slice(end + 2);
      }
    });
  });
  // Wait for the deck's prompt (a first start also starts the background service), then a moment more to settle.
  const ready = Date.now() + (scene.start ?? 15_000);
  while (Date.now() < ready) {
    await pending;
    if (/onecrew>/.test(text(cells(term, cols, rows)))) break;
    await sleep(250);
  }
  await sleep(800);
  for (const s of scene.steps) { child.write(s.text); await sleep(s.wait); }
  await pending;
  // The picture is taken before the program is told to quit: quitting leaves the full-screen view and shows the shell.
  const screen = cells(term, cols, rows);
  // An image counts only where the cells it covers are still empty: one drawn earlier (the loading screen's) was cleared.
  const blank = (i) => { for (let y = i.y; y < Math.min(rows, i.y + Math.ceil(i.height / 20)); y++) for (let x = i.x; x < Math.min(cols, i.x + Math.ceil(i.width / 9)); x++) if (screen[y][x].ch.trim()) return false; return true; };
  const drawn = [...images.values()].filter((i) => i.y < rows && blank(i));
  try { child.write('quit\r'); await sleep(300); child.kill(); } catch { /* already gone */ }
  term.dispose();
  return { screen, cols, rows, images: drawn };
}

const PALETTE = ['#1e1e1e', '#e05561', '#8cc265', '#d18f52', '#4aa5f0', '#c162de', '#42b3c2', '#d7dae0', '#5c6370', '#ff616e', '#a5e075', '#f0a45d', '#4dc4ff', '#de73ff', '#4cd1e0', '#ffffff'];
function paletteColor(i) {
  if (i < 16) return PALETTE[i];
  if (i < 232) { const v = [0, 95, 135, 175, 215, 255]; const n = i - 16; return `rgb(${v[Math.floor(n / 36)]},${v[Math.floor(n / 6) % 6]},${v[n % 6]})`; }
  const g = 8 + (i - 232) * 10; return `rgb(${g},${g},${g})`;
}
const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;

/** The screen as cells: character, width and colours, so the checks and the picture read the same thing. */
export function cells(term, cols, rows) {
  const b = term.buffer.active; const out = [];
  for (let y = 0; y < rows; y++) {
    const ln = b.getLine(b.viewportY + y); const row = [];
    for (let x = 0; x < cols; x++) {
      const c = ln?.getCell(x);
      if (!c) { row.push({ ch: ' ', w: 1 }); continue; }
      let fg = c.isFgDefault() ? undefined : c.isFgRGB() ? hex(c.getFgColor()) : paletteColor(c.getFgColor());
      let bg = c.isBgDefault() ? undefined : c.isBgRGB() ? hex(c.getBgColor()) : paletteColor(c.getBgColor());
      if (c.isInverse()) [fg, bg] = [bg ?? '#16181d', fg ?? '#d7dae0'];
      row.push({ ch: c.getChars() || ' ', w: c.getWidth(), fg, bg, bold: !!c.isBold(), dim: !!c.isDim(), under: !!c.isUnderline() });
    }
    out.push(row);
  }
  return out;
}

export const text = (screen) => screen.map((r) => r.map((c) => (c.w === 0 ? '' : c.ch)).join('').trimEnd()).join('\n');

/**
 * What a person would notice by eye. A line that fills the last column and is cut mid-word was clipped; a screen
 * with a value that leaked from code, an escape code shown as text, or an internal error, is broken.
 */
export function problems(screen) {
  const found = [];
  const cols = screen[0]?.length ?? 0;
  screen.forEach((row, y) => {
    const t = row.map((c) => (c.w === 0 ? '' : c.ch)).join('');
    const leak = /\bundefined\b|\bNaN\b|\[object Object\]|\bnull\b(?!\s*(?:means|is))/.exec(t);
    if (leak) found.push(`line ${y + 1}: "${leak[0]}" shown: ${t.trim().slice(0, 80)}`);
    if (/\u001b|\^\[\[|\[\d+(;\d+)*m/.test(t)) found.push(`line ${y + 1}: an escape code is shown as text`);
    if (/TypeError|ReferenceError|at .+\.ts:\d+|Error: /.test(t)) found.push(`line ${y + 1}: an internal error is shown: ${t.trim().slice(0, 80)}`);
    // The deck keeps the last column free, so text that reaches the column before it met the edge. A right-aligned
    // action (`run again`, `ACTIONS`) is short and set apart by wide spacing; a sentence that reaches the edge was cut.
    const at = (row[cols - 1]?.ch ?? ' ').trim() ? cols - 1 : cols - 2;
    const end = row[at]?.ch ?? ' ';
    const wraps = /^\s*↪/.test(screen[y + 1]?.map((c) => c.ch).join('') ?? '');
    if (end.trim() && !BOX[end] && end !== '…' && end !== '▔' && !wraps) {
      const tail = t.slice(0, at + 1).trimEnd().split(/\s{2,}|\s·\s|\s\|\s/).pop() ?? '';
      if (tail.length > 12) found.push(`line ${y + 1}: text runs past the right edge: …${tail.slice(-40)}`);
    }
    // A wrapped line that starts in the middle of a word: the word was split across two lines.
    const above = y > 0 ? screen[y - 1] : [];
    const prev = (above[cols - 1]?.ch ?? ' ').trim() ? above[cols - 1].ch : above[cols - 2]?.ch ?? ' ';
    if (/^\s*↪ \p{Ll}/u.test(t) && /\p{L}/u.test(prev)) found.push(`line ${y + 1}: a word is split across two lines: ${t.trim().slice(0, 40)}`);
  });
  if (!text(screen).trim()) found.push('the screen is empty');
  return found;
}

const LOGO = (() => { try { return readFileSync(join(ROOT, 'apps', 'onecrew-website', 'assets', 'logo.svg')).toString('base64'); } catch { return ''; } })();
const BOX = { '─': 'h', '━': 'h', '│': 'v', '┃': 'v', '┴': 'hu', '┬': 'hd', '┼': 'hv', '├': 'vr', '┤': 'vl', '└': 'ur', '┘': 'ul', '┌': 'dr', '┐': 'dl', '╵': 'u', '╷': 'd' };
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An SVG of the screen in a window frame. Box-drawing characters are drawn as lines so rules join up at any font. */
export function svg(screen, title, images = []) {
  const cw = 9, ch = 19, pad = 14, bar = 30;
  const rows = screen.length, cols = screen[0]?.length ?? 0;
  const W = cols * cw + pad * 2, H = rows * ch + pad * 2 + bar;
  const fg = '#d7dae0', bg = '#16181d';
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="'DejaVu Sans Mono','SFMono-Regular',Menlo,Consolas,monospace" font-size="15">`,
    `<rect width="${W}" height="${H}" rx="10" fill="${bg}"/><path d="M0 10a10 10 0 0 1 10-10h${W - 20}a10 10 0 0 1 10 10v${bar - 10}h-${W}z" fill="#23262d"/>`,
    ...['#ff5f57', '#febc2e', '#28c840'].map((c, i) => `<circle cx="${20 + i * 20}" cy="15" r="6" fill="${c}"/>`),
    `<text x="${W / 2}" y="20" fill="#9aa0aa" text-anchor="middle" font-size="13">${xml(title)}</text>`];
  screen.forEach((row, y) => {
    const top = bar + pad + y * ch;
    let x = 0;
    while (x < cols) {
      const c = row[x];
      if (c.bg) parts.push(`<rect x="${pad + x * cw}" y="${top}" width="${cw * Math.max(c.w, 1)}" height="${ch}" fill="${c.bg}"/>`);
      x += Math.max(c.w, 1);
    }
    x = 0;
    while (x < cols) {
      const c = row[x]; const color = c.fg ?? fg; const px = pad + x * cw;
      const box = BOX[c.ch];
      if (box) {
        const mx = px + cw / 2, my = top + ch / 2;
        // h and v cross the whole cell; l, r, u and d run from the middle to one side.
        const seg = [];
        if (box.includes('h')) seg.push(`M${px} ${my}H${px + cw}`);
        else {
          if (box.includes('l')) seg.push(`M${px} ${my}H${mx}`);
          if (box.includes('r')) seg.push(`M${mx} ${my}H${px + cw}`);
        }
        if (box.includes('v')) seg.push(`M${mx} ${top}V${top + ch}`);
        else {
          if (box.includes('u')) seg.push(`M${mx} ${top}V${my}`);
          if (box.includes('d')) seg.push(`M${mx} ${my}V${top + ch}`);
        }
        parts.push(`<path d="${seg.join('')}" stroke="${color}" stroke-width="1"${c.dim ? ' opacity="0.6"' : ''}/>`);
        x += 1; continue;
      }
      // A run of characters in one style is one text element, placed by column so every font lines up.
      let end = x; let s = '';
      while (end < cols && !BOX[row[end].ch] && (row[end].fg ?? fg) === color && row[end].bold === c.bold && row[end].dim === c.dim && row[end].under === c.under) { if (row[end].w !== 0) s += row[end].ch; end += Math.max(row[end].w, 1); }
      if (s.trim()) {
        const attrs = `${c.bold ? ' font-weight="bold"' : ''}${c.dim ? ' opacity="0.6"' : ''}${c.under ? ' text-decoration="underline"' : ''}`;
        parts.push(`<text x="${px}" y="${top + 14}" fill="${color}" textLength="${(end - x) * cw}" lengthAdjust="spacingAndGlyphs" xml:space="preserve"${attrs}>${xml(s)}</text>`);
      }
      x = end;
    }
  });
  // A Sixel image sized for a 9x20 pixel cell, scaled to this picture's cells: the product's logo.
  for (const i of images) parts.push(`<image x="${pad + i.x * cw}" y="${bar + pad + i.y * ch}" width="${(i.width * cw) / 9}" height="${(i.height * ch) / 20}" href="data:image/svg+xml;base64,${LOGO}"/>`);
  parts.push('</svg>');
  return parts.join('\n');
}

function gallery(results) {
  const items = results.map((r) => `<figure id="${r.id}"><figcaption><strong>${xml(r.title)}</strong> <code>${r.size}</code>${r.problems.length ? `<ul>${r.problems.map((p) => `<li>${xml(p)}</li>`).join('')}</ul>` : ' <span class="ok">no problems found</span>'}</figcaption><img src="terminal/${r.id}.svg" alt="${xml(r.title)}"></figure>`).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>OneCrew OS screens</title><style>body{font:15px system-ui;background:#0e0f12;color:#d7dae0;margin:2rem}figure{margin:0 0 2.5rem}img{max-width:100%;height:auto}figcaption{margin:.5rem 0}.ok{color:#8cc265}li{color:#f0a45d}</style><h1>OneCrew OS screens</h1>${items}`;
}

async function main(argv) {
  const flag = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--list')) { for (const s of SCENES) console.log(`${s.id.padEnd(18)} ${s.title}`); return 0; }
  const p = packages();
  if (!p) { console.log('node-pty and @xterm/headless are not installed: run npm ci first.'); return 2; }
  const out = resolve(flag('out') ?? join(ROOT, 'build', 'ui-shots'));
  const only = flag('only')?.split(',');
  const scenes = SCENES.filter((s) => !only || only.includes(s.id));
  mkdirSync(join(out, 'terminal'), { recursive: true });
  const base = mkdtempSync(join(tmpdir(), 'onecrew-ui-'));
  const workspaces = {};
  const results = [];
  try {
    for (const scene of scenes) {
      // Each scene gets a fresh data folder, so what one typed does not change the next.
      const ws = fixture(scene.workspace, mkdtempSync(join(base, `${scene.id}-`)));
      if (scene.agent) agentSample(ws.root, ws.home);
      workspaces[scene.id] = ws;
      const { screen, cols, rows, images } = await shoot(p, scene, ws);
      // The scene's own service would go on, and hold its folder.
      run(ws.root, ws.home, ['down']);
      const found = problems(screen);
      writeFileSync(join(out, 'terminal', `${scene.id}.svg`), svg(screen, `onecrew: ${scene.title}`, images));
      writeFileSync(join(out, 'terminal', `${scene.id}.txt`), `${text(screen)}\n`);
      writeFileSync(join(out, 'terminal', `${scene.id}.json`), JSON.stringify(screen));
      results.push({ id: scene.id, title: scene.title, size: `${cols}x${rows}`, problems: found });
      console.log(`${found.length ? 'fail' : 'pass'}  ${scene.id}${found.map((f) => `\n      ${f}`).join('')}`);
    }
  } finally { rmSync(base, { recursive: true, force: true }); }
  writeFileSync(join(out, 'index.html'), gallery(results));
  const failed = results.filter((r) => r.problems.length).length;
  console.log(`${results.length - failed} of ${results.length} screens pass. Pictures: ${join(out, 'index.html')}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
