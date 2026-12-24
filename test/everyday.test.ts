import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute } from '../src/ui/commands.ts';
import { COMPANY_ROWS, everydayHelp, keepsCompany } from '../src/ui/everyday.ts';

const bin = join(import.meta.dirname, '..', 'bin', 'onecrew.js');
const shell = (args: string[], cwd: string) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ONECREW_HOME: join(cwd, '.home') } });
/** A folder onecrew takes for a workspace, with nothing of a company in it. */
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'everyday-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'node .' } }));
  return root;
}

test('default help shows how to run, hand over, check and use agents, on one screen', () => {
  const root = workspace();
  const out = shell(['help'], root).stdout.trimEnd();
  assert.equal(out, everydayHelp({ shell: true, company: false }));
  for (const c of ['deck', 'start <project>', 'next', 'pause', 'tests --changed', 'standards check', 'agent start <name>']) assert.ok(out.includes(`onecrew ${c}`), c);
  assert.equal(shell(['--help'], root).stdout.trimEnd(), out);
  for (const o of [{ shell: true, company: false }, { shell: true, company: true }, { shell: false, company: true }]) {
    const lines = everydayHelp(o).split('\n');
    assert.ok(lines.length <= 24, `${lines.length} rows fit a 24-row screen`);
    assert.ok(lines.every((l) => l.length <= 120), 'and 120 columns');
  }
  assert.match(shell(['help', 'advanced'], root).stdout, /onecrew dispatch/, 'every other command is under help advanced');
});

test('company commands appear once this workspace has people in its registry or a role', () => {
  const root = workspace();
  assert.equal(keepsCompany(root), false);
  assert.equal(keepsCompany(null), false);
  assert.doesNotMatch(shell(['help'], root).stdout, /company setup|onecrew role|onecrew inbox/);

  mkdirSync(join(root, '.onecrew'));
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: [], enabled: ['cto'] }));
  const withRole = shell(['help'], root).stdout;
  for (const [c] of COMPANY_ROWS) assert.ok(withRole.includes(`onecrew ${c}`), c);

  const company = workspace();
  const added = shell(['company', 'people', 'add', 'dana', '--github-id', '1', '--login', 'dana', '--email', 'dana@acme.test', '--department', 'engineering', '--position', 'Owner', '--authority', 'company_owner'], company);
  assert.equal(keepsCompany(company), true, `${added.stdout}${added.stderr}`);
});

test('help at the prompt is the everyday list, and help advanced is every command', async () => {
  const out: string[] = [];
  const ctx = { client: { root: workspace(), call: async () => ({}) } as never, out: (t: string) => out.push(t), interactive: false, json: false, ask: null, quit: () => undefined };
  await execute('help', ctx);
  assert.equal(out.join('\n'), everydayHelp({ shell: false, company: false }));
  out.length = 0;
  await execute('help advanced', ctx);
  assert.match(out.join('\n'), /status \[--json\] +every project/);
});
