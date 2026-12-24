// Response styles: balanced adds nothing, a switch reaches a running session once, and the choice stays personal.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runHook } from '../src/core/standards/hooks.ts';
import { installStandards } from '../src/core/standards/install.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { currentStyle, STYLES, styleCommand, withStyle } from '../src/core/style.ts';
import { unsafeForShim } from '../src/core/agents/tools.ts';
import { sessionBrief } from '../src/core/work/brief.ts';

process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-style-home-'));
delete process.env.ONECREW_STYLE;

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-style-'));
  execFileSync('git', ['init', '-q', root]);
  installStandards(root, { ...defaultOptions('demo'), agentPointers: false }, { actions: {} });
  return root;
}
const say = () => { const lines: string[] = []; return { lines, out: (t: string) => { lines.push(t); } }; };

test('balanced is the default and adds nothing anywhere', () => {
  const root = repo();
  assert.equal(currentStyle(root).style.id, 'balanced');
  assert.equal(STYLES.find((s) => s.id === 'balanced')?.instruction, null);
  assert.equal(withStyle('do it', root), 'do it');
  assert.doesNotMatch(sessionBrief(root, null), /How to answer/);
});

test('the choice is yours, per repository or everywhere, and never written into the repository', () => {
  const root = repo();
  const before = readdirSync(join(root, '.onecrew'));
  const s = say();
  assert.equal(styleCommand(['learn', '--everywhere'], root, s.out), 0);
  assert.equal(styleCommand(['short'], root, s.out), 0);
  assert.deepEqual([currentStyle(root).style.id, currentStyle(root).from], ['concise', 'this repository']);
  assert.equal(currentStyle(repo()).style.id, 'learn', 'another repository follows the choice everywhere');
  assert.equal(currentStyle(root, { ONECREW_STYLE: 'explain' }).style.id, 'explain', 'one terminal can override');
  assert.equal(currentStyle(root, { ONECREW_STYLE: 'nonsense' }).style.id, 'concise');
  assert.match(sessionBrief(root, null), /How to answer\n- Response style: short and precise/);
  assert.match(withStyle('do it', root), /^Response style: short and precise[\s\S]*\ndo it$/);
  assert.deepEqual(readdirSync(join(root, '.onecrew')), before);
  assert.ok(!existsSync(join(root, '.onecrew', 'style.json')));
  assert.equal(styleCommand(['reset'], root, s.out), 0);
  assert.equal(styleCommand(['reset', '--everywhere'], root, s.out), 0);
  assert.equal(currentStyle(root).style.id, 'balanced');
  assert.equal(styleCommand(['loud'], root, s.out), 2);
  assert.match(s.lines.join('\n'), /Choose: concise, balanced, explain, learn/);
});

test('a running session hears a switch once, and nothing when nothing changed', async () => {
  const root = repo();
  const input = JSON.stringify({ cwd: root, session_id: 'abc' });
  const between = async () => (await runHook('check-results', input, process.env, root)).stdout;
  await runHook('session-start', input, process.env, root);
  assert.equal(await between(), undefined, 'balanced costs nothing');
  styleCommand(['explain'], root, () => {});
  assert.match((await between()) ?? '', /Response style: explaining/);
  assert.equal(await between(), undefined, 'told once');
  styleCommand(['balanced'], root, () => {});
  assert.match((await between()) ?? '', /balanced again/);
  styleCommand(['reset'], root, () => {});
  assert.equal(await between(), undefined);
});

test('a session started in a chosen style gets it in its brief, not twice', async () => {
  const root = repo();
  styleCommand(['learn'], root, () => {});
  const input = JSON.stringify({ cwd: root, session_id: 'new' });
  assert.match((await runHook('session-start', input, process.env, root)).stdout ?? '', /Teach while you build/);
  assert.equal((await runHook('check-results', input, process.env, root)).stdout, undefined);
  styleCommand(['reset'], root, () => {});
});

test('every instruction can be passed as a command argument, and the hook that carries a switch is always wired', () => {
  for (const s of STYLES) if (s.instruction) assert.equal(unsafeForShim('claude.cmd', [s.instruction], 'win32'), null, s.id);
  const root = repo();
  const settings = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("fs").readFileSync(".claude/settings.json","utf8"))'], { cwd: root, encoding: 'utf8' });
  assert.match(settings, /UserPromptSubmit[\s\S]*hook check-results/);
});
