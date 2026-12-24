// Inside the product a command is named as it is typed there; only another terminal needs the program's name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insideText } from '../src/ui/commands.ts';

test('the program name is dropped from commands shown inside the product', () => {
  assert.equal(insideText('No usage recorded yet. Run work with onecrew dispatch, or onecrew usage import claude <transcript>.'), 'No usage recorded yet. Run work with dispatch, or usage import claude <transcript>.');
  assert.equal(insideText("the local web is not running (onecrew ui start)"), 'the local web is not running (ui start)');
});

test('it stays where a command is for another terminal, in the name’s own example, and in prose', () => {
  for (const kept of ['Run it in a terminal: onecrew open web', 'start it in a shell: onecrew usage otel', '"onecrew start" and "start" mean the same', 'onecrew stores none', 'OneCrew OS']) assert.equal(insideText(kept), kept);
});
