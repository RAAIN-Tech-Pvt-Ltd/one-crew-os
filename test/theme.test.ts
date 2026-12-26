// The theme is remembered, cycles when no name is given, and `system` never touches the terminal's colours.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coloring, paint, setColor } from '../src/ui/ansi.ts';
import { nextTheme, readTheme, saveTheme, themeOff, themeOn } from '../src/ui/theme.ts';

test('system, dark and light', () => {
  const home = mkdtempSync(join(tmpdir(), 'crew-theme-'));
  try {
    assert.equal(readTheme(home), 'system');
    saveTheme('light', home);
    assert.equal(readTheme(home), 'light');
  } finally { rmSync(home, { recursive: true, force: true }); }
  assert.deepEqual([nextTheme('system'), nextTheme('dark'), nextTheme('light')], ['dark', 'light', 'system']);
  assert.equal(nextTheme('dark', 'Light'), 'light');
  assert.equal(nextTheme('dark', 'blue'), null);
  assert.equal(themeOn('system') + themeOff('system'), '');
  assert.match(themeOn('light'), /\]11;#fbfbfa/);
  assert.match(themeOff('dark'), /\]111/);
});

// White (37) on a white window is what a person saw in xterm and would see in macOS Terminal's own light profile.
test('plain text takes the terminal\'s own text colour, so it can be read on any background', () => {
  const was = coloring();
  try {
    setColor(true);
    for (const c of ['white', 'gray'] as const) assert.equal(paint('text', c), '\u001b[39mtext\u001b[0m');
  } finally { setColor(was); }
});
