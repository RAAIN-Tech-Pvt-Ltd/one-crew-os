// The screen checks a person would otherwise do by eye (scripts/test/ui-shots.mjs), and the line-fitting they guard:
// a word kept whole when a line wraps, a notice wrapped between words, hints dropped on a narrow screen, and an answer's
// heading that never runs past the edge. The pictures themselves are taken with `npm run shots:ui`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { problems, SCENES, svg, text, type Cell } from '../scripts/test/ui-shots.mjs';
import { displayWidth } from '../src/ui/ansi.ts';
import { answerHeading } from '../src/ui/dash.ts';
import { fitParts, homeRows } from '../src/ui/home.ts';
import { CONTINUES, wrapLine, wrapWords } from '../src/ui/wrap.ts';

/** A screen of `cols` columns from lines of text, one cell per character. */
const screen = (cols: number, ...lines: string[]): Cell[][] => lines.map((l) => Array.from(l.padEnd(cols).slice(0, cols)).map((ch) => ({ ch, w: 1 })));

test('a sentence cut by the right edge, a split word and a leaked value are reported', () => {
  const cut = problems(screen(40, 'Inbox', 'unknown project: Try: projects to list t'));
  assert.equal(cut.length, 1);
  assert.match(cut[0]!, /line 2: text runs past the right edge/);
  assert.match(problems(screen(40, 'a long line that wraps at the edge here x', '↪ ords go on'))[0]!, /line 2: a word is split across two lines/);
  assert.match(problems(screen(40, 'cost: NaN'))[0]!, /"NaN" shown/);
  assert.match(problems(screen(40, 'owner: [object Object]'))[0]!, /\[object Object\]/);
  assert.match(problems(screen(40, 'TypeError: x is not a function'))[0]!, /internal error/);
  assert.match(problems(screen(40, 'colour \u001b[31mred'))[0]!, /escape code/);
  assert.deepEqual(problems(screen(10, '', '')), ['the screen is empty']);
});

test('right-aligned actions, rules and an ellipsis at the edge are not reported', () => {
  assert.deepEqual(problems(screen(40, 'PROJECT   STATE                ACTIONS ', '  web     stopped            run again ', '─'.repeat(40), 'a line cut with an ellipsis on purpose …')), []);
  assert.deepEqual(problems(screen(40, 'a long line that wraps at the edge ', '↪ here and goes on')), [], 'a wrap between words is fine');
});

test('the picture is an SVG with the text placed by column and box lines drawn as lines', () => {
  const s = screen(20, 'Inbox │ Roles', '─'.repeat(20), 'a < b & c');
  const out = svg(s, 'onecrew: test');
  assert.match(out, /^<svg [^>]*width="208"/);
  assert.match(out, /onecrew: test/);
  assert.match(out, /a &lt; b &amp; c/, 'text is escaped');
  assert.match(out, /<path d="M[\d.]+ [\d.]+V[\d.]+"/, 'a vertical bar is one line');
  assert.equal(text(s), 'Inbox │ Roles\n' + '─'.repeat(20) + '\na < b & c');
});

test('an image the program drew is placed in the picture at its cell, as the real logo', () => {
  const s = screen(20, '', '');
  assert.doesNotMatch(svg(s, 't'), /<image/);
  const out = svg(s, 't', [{ x: 2, y: 1, width: 63, height: 60 }]);
  assert.match(out, /<image x="32" y="63" width="63" height="57" href="data:image\/svg\+xml;base64,[A-Za-z0-9+/]{100,}/);
});

test('one scene shows the logo a terminal without images draws', () => {
  assert.ok(SCENES.some((s) => s.logo === 'text'));
});

test('every scene has a unique id and a fixture the tool knows', () => {
  const ids = SCENES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(SCENES.every((s) => s.workspace === 'empty' || s.workspace === 'busy'));
  assert.ok(SCENES.some((s) => s.size?.[0] === 80), 'one scene is the smallest window a person is likely to use');
});

test('a wrapped line breaks between words, and still loses nothing', () => {
  const line = 'logs <name> a project output, optionally only lines holding the text';
  const rows = wrapLine(line, 40);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => displayWidth(r) <= 40));
  assert.match(rows[0]!, /output, $/, 'the first row ends after a whole word and its space');
  assert.equal(rows[1], `${CONTINUES}optionally only lines holding the text`);
  assert.equal(wrapLine('x'.repeat(50), 20).length, 3, 'a line with no space is still cut, so nothing runs off the edge');
});

test('a notice wraps between words with the rows after the first indented', () => {
  const rows = wrapWords("> unknown project 'shop-site': no project here has that name. Try: projects to list them, or projects add <folder>", 50);
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((r) => displayWidth(r) <= 50));
  assert.ok(rows.slice(1).every((r) => r.startsWith('  ') && r[2] !== ' '));
  assert.equal(rows.map((r) => r.trim()).join(' '), "> unknown project 'shop-site': no project here has that name. Try: projects to list them, or projects add <folder>");
  assert.deepEqual(wrapWords('short', 50), ['short']);
  assert.ok(wrapWords(`/home/${'a'.repeat(80)}`, 30).every((r) => displayWidth(r) <= 30), 'a long path is cut into pieces');
});

test('hints are dropped from the end until the line fits, the first one always stays', () => {
  const parts = ['No coding agent signed in', 'account add claude [name]', 'or sign in from your own terminal'];
  assert.equal(fitParts(parts, 200), parts.join('   ·   '));
  assert.equal(fitParts(parts, 70), 'No coding agent signed in   ·   account add claude [name]');
  assert.equal(fitParts(parts, 5), 'No coding agent signed in');
});

test('an answer heading drops its key hints, then cuts with an ellipsis, on a narrow screen', () => {
  const said = '$ status · finished · Esc closes this answer';
  const where = 'status: lines 1-17 of 17   (PageDown, End follows; find <text>, F3 older, Shift+F3 newer)';
  assert.equal(answerHeading(said, where, 200), `${said}   |   ${where}`);
  assert.equal(answerHeading(said, where, 90), `${said}   |   status: lines 1-17 of 17`);
  const cut = answerHeading(said, where, 40);
  assert.equal(displayWidth(cut), 40);
  assert.ok(cut.endsWith('…'));
  assert.equal(answerHeading(undefined, 'web: lines 1-2 of 2', 80), 'web: lines 1-2 of 2');
});

test('a repository that was never set up says so on the Inbox, in a line that fits the screen', () => {
  const s = { git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'repo', gitChanged: 0 }], entries: [] } as never;
  const rows = (notSetUp: boolean, width: number) => homeRows(s, [], null, { notSetUp }, 'overview', [], width).map((r) => r.text);
  assert.match(rows(true, 120)[0]!, /^This repository is not set up yet, so standards, rules and companions are off   ·   setup/);
  assert.ok(rows(true, 80).every((r) => displayWidth(r) <= 80), 'every line fits an 80-column window');
  assert.ok(!rows(false, 120).some((r) => /not set up/.test(r)));
  assert.ok(rows(true, 120).some((r) => /Nothing needs you right now/.test(r)), 'the notice is not counted as something that needs you');
});
