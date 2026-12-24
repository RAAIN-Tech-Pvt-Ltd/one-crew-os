import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EntryView, ProjectView, StatusView } from '../src/core/protocol.ts';
import { footerLine } from '../src/ui/footer.ts';

const project = (name: string) => ({ name }) as ProjectView;
const entry = (name: string, state: EntryView['state'], extra: Partial<EntryView> = {}) =>
  ({ name, project: name, kind: 'service', state, exitCode: null, tail: [], note: undefined, ...extra }) as unknown as EntryView;
const view = (projects: ProjectView[], entries: EntryView[]): Pick<StatusView, 'projects' | 'entries'> => ({ projects, entries });
const inbox = { open: null, parts: false, git: false };

test('the footer on the Inbox says what to type next for what is on screen', () => {
  assert.match(footerLine(view([], []), inbox), /^No projects yet: setup finds them/);
  assert.match(footerLine(view([project('web')], [entry('web', 'stopped')]), inbox), /^start web runs it/);
  assert.match(footerLine(view([project('web')], [entry('web', 'running')]), inbox), /^Type a project's name to open it/);
  const stuck = entry('web', 'exited', { exitCode: 1, tail: ['Error: listen EADDRINUSE: address already in use :::3000'] });
  assert.match(footerLine(view([project('web')], [stuck]), inbox), /^web stopped\. Try: free web, then start web/);
});

test('the footer on a project screen names its own next steps, with no project name to type', () => {
  const on = { open: 'web', parts: false, git: false };
  assert.match(footerLine(view([project('web')], [entry('web', 'running')]), on), /^stop, restart or logs/);
  assert.match(footerLine(view([project('web')], [entry('web', 'stopped')]), on), /^start runs it/);
  const lost = entry('web', 'lost');
  assert.match(footerLine(view([project('web')], [lost]), on), /^It stopped\. Try: start/);
});

test('a screen with parts, the Git screen and any other screen each get their own line, and every line says how to go back', () => {
  const s = view([project('web')], [entry('web', 'running')]);
  assert.match(footerLine(s, { open: 'quality', parts: true, git: false }), /Alt\+← and Alt\+→/);
  assert.match(footerLine(s, { open: 'git', parts: false, git: true }), /^Type git status, commit, pull, push or pr/);
  assert.match(footerLine(s, { open: 'settings', parts: false, git: false }), /^help lists the commands/);
  for (const place of [inbox, { open: 'web', parts: false, git: false }, { open: 'git', parts: false, git: true }, { open: 'quality', parts: true, git: false }]) {
    assert.match(footerLine(s, place), /Esc (goes back|leaves)$/);
  }
});
