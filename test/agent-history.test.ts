// Up and down in an account tab walk what was asked in that session.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { askedLines, PaneStore } from '../src/core/agentpane/sessions.ts';
import { LineEditor } from '../src/ui/editor.ts';

test('earlier requests of the session come back with up, newest first, and down returns the draft', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'crew-hist-'));
  const store = new PaneStore(dir(), dir());
  const pane = new AgentPane(store.root, store);
  const s = pane.current('claude', 'claude');
  store.say(s.id, [...askedLines('first'), 'ok', ...askedLines('second'), 'ok']);
  const editor = new LineEditor();
  editor.type('dra');
  const arrow = (key: 'up' | 'down') => { editor.load(pane.asked(s.id)); editor[key](); return editor.buffer; };
  assert.deepEqual([arrow('up'), arrow('up'), arrow('up'), arrow('down'), arrow('down')], ['second', 'first', 'first', 'second', 'dra']);
});
