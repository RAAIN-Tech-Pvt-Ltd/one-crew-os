// The top bar offers the web version, with or without git, wide or narrow.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { whereBadge } from '../src/core/places.ts';
import { headerRow, labelAt, themeLabel, WEB_LABEL, webLinkAt } from '../src/ui/header.ts';
import { nextTheme, type Theme, THEMES } from '../src/ui/theme.ts';

const base = { root: '/w', daemon: { pid: 1, startedAt: 0, version: '1' } };
const headerRows = (status: unknown, width: number, theme: Theme = 'system') => [headerRow({ status: status as never, where: whereBadge({}), theme }, width)];

test('the web link is in the top bar and a click finds it', () => {
  for (const [git, width] of [[{ branch: 'dev', ahead: 0, behind: 0, total: 0 }, 140], [undefined, 140], [undefined, 80]] as const) {
    const rows = headerRows({ ...base, git }, width);
    const at = webLinkAt(rows)!;
    assert.equal(rows[at.y - 1]!.map((c) => c.t).join('').slice(at.from - 1, at.to), WEB_LABEL);
  }
});

test('at 80 columns the web link and the theme button stay, and a long branch name does not push a row past the edge', () => {
  const git = { branch: 'feature/a-rather-long-branch-name-for-the-header', ahead: 2, behind: 1, total: 3 };
  for (const width of [80, 90, 100, 120]) {
    const rows = headerRows({ ...base, git }, width);
    assert.ok(webLinkAt(rows), `${width} columns: the web link is shown`);
    assert.ok(labelAt(rows, themeLabel('system')), `${width} columns: the theme button is shown`);
    for (const row of rows) assert.ok([...row.map((c) => c.t).join('')].length <= width, `${width} columns: a row fits`);
  }
});

test('each theme shows its own mark and name, so every click on the theme button changes what it shows', () => {
  const git = { branch: 'dev', ahead: 0, behind: 0, total: 0 };
  assert.equal(new Set(THEMES.map(themeLabel)).size, THEMES.length);
  assert.equal(new Set(THEMES.map((t) => [...themeLabel(t)][0])).size, THEMES.length, 'a mark for each theme');
  for (const width of [140, 80, 70]) {
    let theme: Theme = 'system';
    for (let click = 0; click < THEMES.length; click++) {
      const rows = headerRows({ ...base, git }, width, theme);
      const at = labelAt(rows, themeLabel(theme));
      assert.ok(at, `${width} columns: the ${theme} label is shown`);
      assert.ok(themeLabel(theme).endsWith(theme), `${theme} names itself`);
      for (const other of THEMES) if (other !== theme) assert.equal(labelAt(rows, themeLabel(other)), null, `${width} columns: ${other} is not shown while ${theme} is on`);
      for (const row of rows) assert.ok([...row.map((c) => c.t).join('')].length <= width, `${width} columns: a row fits`);
      theme = nextTheme(theme)!;
    }
  }
});
