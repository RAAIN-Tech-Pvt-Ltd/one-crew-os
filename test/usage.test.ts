// A line that is nearly right gets the part of the help about it, and a mistyped option is said.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { COMPANY_HELP, runCompany } from '../src/core/company/cli.ts';
import { helpFor, unknownOption } from '../src/core/usage.ts';

const HELP = 'onecrew box open <id> [--fast]   open it\n  a note about opening\nonecrew box list|show <id> [--as <id>]   see it\nAnything else';

test('help for a part is its own lines, and a part that does not exist is named with those that do', () => {
  assert.equal(helpFor(HELP, ['box', 'open']), 'onecrew box open <id> [--fast]   open it\n  a note about opening');
  assert.equal(helpFor(HELP, ['box', 'show', 'x']), 'onecrew box list|show <id> [--as <id>]   see it');
  assert.match(helpFor(HELP, ['box', 'shut']), /there is no 'box shut'. It is one of: open, list, show/);
  assert.equal(helpFor(HELP, ['box']), HELP);
  assert.equal(unknownOption(HELP, ['box', 'open', '1', '--slow']), '--slow');
  assert.equal(unknownOption(HELP, ['box', 'open', '1', '--fast', '--json'], ['--json']), null);
});

test('onecrew company refuses an option it would have passed over, and changes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-usage-')), said: string[] = [];
  const run = async (...args: string[]): Promise<[number, string]> => { said.length = 0; return [await runCompany(args, root, (t) => said.push(t)), said.join('\n')]; };
  const [code, text] = await run('scope', 'add', 'product', 'shop', '--department', 'eng');
  assert.equal(code, 2);
  assert.match(text, /unknown option --department; nothing was changed\nonecrew company scope add/);
  assert.ok((await run('nosuch'))[1].length < 400);
  assert.equal((await run('--help'))[1], COMPANY_HELP);
});
