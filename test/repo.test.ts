import { readQueueFile } from '../src/core/work/queue-file.ts';
import { uninstall } from '../src/core/uninstall.ts';
import { planUninstall } from '../src/core/standards/uninstall.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { callRepo } from '../src/core/repo/api.ts';
import { runRepo, tokenize } from '../src/core/repo/commands.ts';
import type { RepoIO } from '../src/core/repo/commands.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { runSetup } from '../src/core/setup.ts';
import { stripAnsi } from '../src/ui/ansi.ts';
import { loadOptions } from '../src/core/standards/options.ts';
import { waitFor } from '../src/core/standards/background.ts';
import { recordCheck } from '../src/core/work/brief.ts';
import type { RunReport } from '../src/core/standards/checks.ts';
import { makeRepo } from './helpers.ts';

function io(root: string, answers: string[] = []): RepoIO & { text: () => string; lines: string[] } {
  const lines: string[] = [];
  return {
    lines, text: () => stripAnsi(lines.join('\n')),
    call: <T>(m: string, p?: unknown) => callRepo(root, m, p) as Promise<T>,
    out: (t) => lines.push(t), json: false, cwd: root, who: { session: 's-test', agent: 'human' },
    ask: answers.length ? async () => answers.shift() ?? '' : null,
  };
}

const pkg = JSON.stringify({ name: 'demo', scripts: { lint: 'node -e 0', test: 'node --test' } });

test('tokenize keeps quoted words together', () => {
  assert.deepEqual(tokenize(`work add "Fix the login" --label 'p1 bug' x`), ['work', 'add', 'Fix the login', '--label', 'p1 bug', 'x']);
  assert.deepEqual(tokenize('pause --summary ""'), ['pause', '--summary', '']);
});

test('--help on a repository command shows help and changes nothing', async () => {
  const r = makeRepo({ 'README.md': 'x\n' });
  const a = io(r.root);
  assert.equal(await runRepo(['pause', '--help'], a), 0);
  assert.match(a.text(), /Work \(the ordered work/);
  assert.ok(!existsSync(join(r.root, '.work', 'handoff.md')), 'help did not write a handoff');
});

test('an unknown flag is a usage error, not a silent no-op', async () => {
  const r = makeRepo({ 'README.md': 'x\n' });
  await assert.rejects(runRepo(['pause', '--sumary', 'login done'], io(r.root)), /unknown flag --sumary/);
  await assert.rejects(runRepo(['work', 'list', '--al'], io(r.root)), /unknown flag --al/);
  assert.ok(!existsSync(join(r.root, '.work', 'handoff.md')), 'a typo wrote nothing');
});

test('standards: install needs confirmation, then check, status, update, governance and uninstall of one part behave as documented', async () => {
  const r = makeRepo({ 'package.json': pkg, 'test/a.test.mjs': "import {test} from 'node:test'; test('a', () => {});\n" });
  await assert.rejects(runRepo(['standards', 'install', '--preset', 'standard'], io(r.root)), /--yes/);
  assert.ok(!existsSync(join(r.root, '.onecrew', 'standards.json')), 'nothing written without confirmation');
  const a = io(r.root);
  assert.equal(await runRepo(['standards', 'install', '--preset', 'standard', '--yes'], a), 0);
  assert.match(a.text(), /written \d+/);
  assert.ok(existsSync(join(r.root, 'CLAUDE.md')));
  assert.equal(await runRepo(['standards', 'set', 'steps', 'auto'], io(r.root)), 0);
  const c = io(r.root);
  assert.equal(await runRepo(['standards', 'check', '--tier', 'full'], c), 0);
  assert.match(c.text(), /step:test/);

  r.write('leak.txt', `token ghp_${'b'.repeat(36)}\n`);
  const bad = io(r.root);
  assert.equal(await runRepo(['standards', 'check'], bad), 1, 'a failing check exits 1');
  assert.match(bad.text(), /FAIL\s+secrets\.scan/);
  rmSync(join(r.root, 'leak.txt'));

  writeFileSync(join(r.root, '.claude', 'rules', 'communication.md'), '# Mine\n');
  rmSync(join(r.root, '.claude', 'rules', 'writing-style.md'));
  const st = io(r.root);
  await runRepo(['standards', 'status'], st);
  assert.match(st.text(), /modified\s+core\s+\.claude\/rules\/communication\.md/);
  assert.match(st.text(), /missing\s+core\s+\.claude\/rules\/writing-style\.md/);
  const gov = io(r.root);
  assert.equal(await runRepo(['governance'], gov), 1, 'a removed governance file fails governance');
  assert.match(gov.text(), /governance file\(s\) were removed/);
  const up = await callRepo(r.root, 'standards.update', {}) as { written: string[]; left: { path: string }[] };
  assert.ok(up.written.includes('.claude/rules/writing-style.md'), 'update restores a missing file');
  assert.ok(up.left.some((l) => l.path === '.claude/rules/communication.md'), 'and keeps the edited one');
  assert.equal(readFileSync(join(r.root, '.claude', 'rules', 'communication.md'), 'utf8'), '# Mine\n');

  const rm = io(r.root);
  const others = planUninstall(r.root).map((p) => p.id).filter((id) => id !== 'core' && id !== 'settings');
  assert.equal(await uninstall(['--keep', others.join(','), '--yes'], { root: r.root, workspace: r.root, home: join(r.root, '.home'), userHome: join(r.root, '.home') }, { out: rm.out, ask: null }), 0, rm.text());
  assert.ok(!existsSync(join(r.root, 'CLAUDE.md')), 'an unchanged file of the part is removed');
  assert.ok(existsSync(join(r.root, '.claude', 'rules', 'communication.md')), 'an edited one is kept');
  const opts = JSON.parse(readFileSync(join(r.root, '.onecrew', 'standards.json'), 'utf8')) as { packs: string[] };
  assert.ok(!opts.packs.includes('core'));
});

test('work map: add, next, start, note, done with evidence, pause, resume and verify through the commands', async () => {
  const r = makeRepo({ 'package.json': pkg });
  await runRepo(['standards', 'install', '--preset', 'minimal', '--yes'], io(r.root));
  const run = async (...args: string[]) => { const x = io(r.root); const code = await runRepo(args, x); return { code, text: x.text() }; };
  await run('work', 'add', 'Build login');
  await run('work', 'add', 'Test login', '--depends', 'W-1');
  assert.match((await run('next')).text, /next: W-1[\s\S]*unblocks W-2/);
  await assert.rejects(runRepo(['work', 'start', 'W-2'], io(r.root)), /waits on W-1/);
  assert.match((await run('work', 'start')).text, /started W-1/);
  await assert.rejects(runRepo(['work', 'start', 'W-1'], { ...io(r.root), who: { session: 's-other', agent: 'claude-code' } }), /held by human/);
  assert.match((await run('work', 'note', 'form', 'done')).text, /noted on W-1/);
  await assert.rejects(runRepo(['work', 'note', `key sk-ant-${'x'.repeat(30)}`], io(r.root)), /Anthropic API key/);
  const done = await run('work', 'done');
  assert.match(done.text, /W-1 done \(checks: pass/);
  const pause = await run('pause', '--summary', 'login form built', '--next', 'write the tests');
  assert.equal(pause.code, 0);
  assert.ok(existsSync(join(r.root, '.todo', 'handoff.md')));
  const brief = (await run('resume')).text;
  assert.match(brief, /summary: login form built/);
  assert.match(brief, /next: write the tests/);
  await run('pause', '--summary', 'comma check', '--next', 'read alpha, then beta', '--next', 'gamma');
  assert.match((await run('resume')).text, /next: read alpha, then beta\n- next: gamma/, 'a comma stays in its sentence, and a second flag is a second step');
  assert.match((await run('work', 'verify')).text, /journal intact/);
  const journal = join(r.root, '.todo', 'journal.jsonl');
  writeFileSync(journal, readFileSync(journal, 'utf8').replace('Build login', 'Build logout'));
  assert.equal((await run('work', 'verify')).code, 1, 'an edited journal is detected');
});

test('work done reuses a green full tier for an unchanged tree, and a changed tree says the full tier is in the background', async () => {
  const r = makeRepo({ 'package.json': pkg });
  await runRepo(['standards', 'install', '--preset', 'minimal', '--yes'], io(r.root));
  const run = async (...args: string[]) => { const x = io(r.root); const code = await runRepo(args, x); return { code, text: x.text() }; };
  await run('work', 'add', 'A');
  await run('work', 'start');
  const first = await run('work', 'done');
  assert.match(first.text, /checks: pass/);
  assert.match(first.text, /fast tier[\s\S]*full tier (started|is already running) in the background[\s\S]*not verified by it yet/);
  // The background run the first close started must finish before the planted record can be trusted.
  const settled = await waitFor(r.root, 60_000);
  assert.ok(settled && settled.status !== 'running');

  // A green full tier recorded for exactly this tree is the evidence, reused rather than re-run.
  const o = loadOptions(r.root)!;
  recordCheck(r.root, { tier: 'full', ok: true, results: [], files: 0 } as unknown as RunReport, o);
  await run('work', 'add', 'B');
  await run('work', 'start');
  const second = await run('work', 'done');
  assert.match(second.text, /full tier passed \d+ minute\(s\) ago on this unchanged tree \(reused, not re-run/);

  // A changed tree cannot reuse it: the fast tier decides now, the full tier runs behind.
  writeFileSync(join(r.root, 'b.js'), 'const b = 1;\n');
  await run('work', 'add', 'C');
  await run('work', 'start');
  const third = await run('work', 'done');
  assert.match(third.text, /fast tier[\s\S]*the full tier (started|is already running) in the background/);
});

test('toolbox, git, pr and tests commands run end to end in a repository', async () => {
  const r = makeRepo({ 'package.json': pkg, 'test/a.test.mjs': "import {test} from 'node:test'; test('a', () => {});\n", 'src/a.js': '// TODO\n' });
  const run = async (...args: string[]) => { const x = io(r.root); const code = await runRepo(args, x); return { code, text: x.text() }; };
  assert.match((await run('todos')).text, /1 marker\(s\)[\s\S]*say nothing about why/);
  assert.match((await run('map')).text, /JavaScript/);
  assert.match((await run('git', 'branch', 'new', 'feat/x')).text, /on new branch feat\/x/);
  r.write('src/b.js', 'export const b = 1;\n');
  assert.match((await run('git', 'status')).text, /untracked:[\s\S]*src\/b\.js/);
  await run('git', 'stage', 'src/b.js');
  assert.match((await run('commit')).text, /^feat\(src\): <what this change does/m);
  await assert.rejects(runRepo(['git', 'commit', '-m', 'feat(src): <what this change does, in the imperative>'], io(r.root)), /placeholder/);
  assert.match((await run('git', 'commit', '-m', 'feat(src): add b')).text, /committed \w+ on feat\/x/);
  assert.match((await run('git', 'push')).text, /pushed feat\/x/);
  assert.match((await run('pr', 'draft')).text, /feat\(src\): add b[\s\S]*## Evidence/);
  assert.match((await run('tests', 'list')).text, /repo\/test\s+unit\s+node:test/);
  const t = await run('tests', '--all');
  assert.equal(t.code, 0);
  assert.match(t.text, /pass\s+repo\/test[\s\S]*1 passed, 0 failed/);
  assert.match((await run('tests', 'history')).text, /repo\/test:pass/);
  assert.match((await run('review', '--pr')).text, /review \(pr\)/);
  await assert.rejects(runRepo(['decide', 'Use SQLite later'], io(r.root)), /install the docs part/);
});

test('hooks refuse protected edits and agent signatures, and fail open when they cannot run', async () => {
  const r = makeRepo();
  await runRepo(['standards', 'install', '--preset', 'minimal', '--signatures', '--yes'], io(r.root));
  const payload = (o: object) => JSON.stringify({ cwd: r.root, ...o });
  const edit = await runHook('protected-paths', payload({ tool_name: 'Write', tool_input: { file_path: join(r.root, '.env') } }), {}, r.root);
  assert.equal(edit.code, 2);
  assert.match(edit.stderr ?? '', /secrets file/);
  const write = async (file: string) => (await runHook('protected-paths', payload({ tool_name: 'Write', tool_input: { file_path: join(r.root, file) } }), {}, r.root)).code;
  for (const real of ['.env.release', '.env.local', 'apps/web/.env', 'apps/web/.env.production', '.env.example.local']) assert.equal(await write(real), 2, `${real} holds secrets`);
  for (const template of ['.env.example', '.env.release.example', 'apps/web/.env.example']) assert.equal(await write(template), 0, `${template} holds placeholders`);
  assert.equal((await runHook('protected-paths', payload({ tool_name: 'Write', tool_input: { file_path: join(r.root, 'src', 'ok.ts') } }), {}, r.root)).code, 0);
  const sig = await runHook('refuse-signature', payload({ tool_name: 'Bash', tool_input: { command: 'git commit -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"' } }), {}, r.root);
  assert.equal(sig.code, 2);
  assert.equal((await runHook('protected-paths', 'not json', {}, r.root)).code, 0, 'a broken payload is allowed, not blocked');
  const start = await runHook('session-start', payload({ session_id: 'abc12345' }), {}, r.root);
  assert.match(start.stdout ?? '', /crew session brief/);
  assert.ok((start.stdout ?? '').length <= 3500);
});

test('guided setup installs the chosen standards kit and session continuity only after the final confirmation', async () => {
  const r = makeRepo({ 'package.json': pkg, 'TODO.md': '- [ ] first thing\n- [x] done thing\n' });
  const answers: Record<string, string> = { layout: '2', standards: '1', signatures: 'y', 'work-github': 'n', 'work-move': 'y', confirm: 'n' };
  const said: string[] = [];
  const ioSetup = { say: (t: string) => said.push(t), ask: async (_q: string, key: string) => answers[key] ?? '' };
  assert.equal(await runSetup(ioSetup, { cwd: r.root, yes: false, scope: 'company' }), null);
  assert.ok(!existsSync(join(r.root, '.onecrew', 'standards.json')), 'nothing is written when the review is declined');
  assert.match(said.join('\n'), /Step 8 of 11: Rules for your AI assistant[\s\S]*Step 9 of 11: Shared to-do list[\s\S]*Step 10 of 11: Company OS[\s\S]*Step 11 of 11: Check and save/);
  answers.confirm = 'y';
  const res = await runSetup(ioSetup, { cwd: r.root, yes: false, scope: 'company' });
  assert.ok(res);
  const o = JSON.parse(readFileSync(join(r.root, '.onecrew', 'standards.json'), 'utf8')) as { preset: string; forbidAgentSignatures: boolean; work: { source: string; oneList?: boolean } };
  assert.equal(o.preset, 'minimal');
  assert.equal(o.forbidAgentSignatures, true);
  assert.deepEqual([o.work.source, o.work.oneList], ['manual', true]);
  const q = readQueueFile(join(r.root, '.todo', 'queue.json'))!;
  assert.equal(q.order.length, 2, 'the list was moved into .todo/tasks.md');

  const r2 = makeRepo();
  const quiet = { say: () => undefined, ask: async () => '' };
  await runSetup(quiet, { cwd: r2.root, yes: true });
  assert.ok(!existsSync(join(r2.root, '.onecrew', 'standards.json')), '--yes alone leaves the kit out');
  await runSetup(quiet, { cwd: r2.root, yes: true, preset: { standards: 'standard' } });
  assert.ok(existsSync(join(r2.root, 'CLAUDE.md')), '--standards standard installs it');
});

test('generated project folders are relative, not an absolute path of this machine', async () => {
  const { readFileSync, mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'crew-rel-'));
  mkdirSync(join(root, 'web'));
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"node -e 0"}}');
  writeFileSync(join(root, 'web', 'package.json'), '{"scripts":{"dev":"node -e 0"}}');
  const cli = join(import.meta.dirname, '..', 'bin', 'onecrew.js');
  const r = spawnSync(process.execPath, [cli, 'standards', 'install', '--yes'], { cwd: root, encoding: 'utf8', env: { ...process.env, ONECREW_HOME: mkdtempSync(join(tmpdir(), 'crew-rel-home-')) } });
  assert.equal(r.status, 0, r.stderr);
  const map = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
  assert.ok(!map.includes(root) && !map.includes(root.split(String.fromCharCode(92)).join('/')), map);
});

test('setup says how to answer, asks again after a wrong folder, and notices an existing setup', async () => {
  const r = makeRepo({ 'package.json': pkg });
  const said: string[] = [];
  const roots = ['no-such-folder', ''];
  const asked: string[] = [];
  const talking = { say: (t: string) => said.push(t), ask: async (q: string, key: string) => { asked.push(q); return key === 'root' ? roots.shift() ?? '' : key === 'standards' ? '1' : ''; } };
  assert.ok(await runSetup(talking, { cwd: r.root, yes: false, scope: 'company' }), 'a wrong folder does not end the setup');
  assert.match(said.join('\n'), /accepts the suggested answer[\s\S]*there is no folder at/);
  assert.ok(asked.some((q) => q.startsWith('Press Enter to use this folder')));
  assert.ok(!said.join('\n').includes('already set up'));
  said.length = 0;
  await runSetup(talking, { cwd: r.root, yes: false, scope: 'company' });
  assert.match(said.join('\n'), /already set up in .*onecrew deck/);
  const never = { say: (t: string) => said.push(t), ask: async () => 'still-not-a-folder' };
  assert.equal(await runSetup(never, { cwd: r.root, yes: false, scope: 'company' }), null, 'it gives up after three tries');
});

test('the GitHub commands ask before each write, send nothing on a no, and say what they need (issue 80)', async () => {
  const sent: { m: string; p: unknown }[] = [];
  const lines: string[] = [];
  const make = (answers: string[] | null): RepoIO => ({
    call: async <T>(m: string, p?: unknown) => {
      sent.push({ m, p });
      if (m.endsWith('.list') || m === 'pr.failed') return [] as T;
      if (m === 'git.compare') return { branch: 'feature/a', against: 'dev', ahead: 1, behind: 0, commits: [{ hash: 'abc1234', subject: 'feat: a' }], files: ['a.txt'] } as T;
      return 'ok' as T;
    },
    out: (t) => lines.push(t), json: false, cwd: '/nowhere', who: { session: 's-test', agent: 'human' },
    ask: answers ? async () => answers.shift() ?? '' : null,
  });
  await runRepo(['issue', 'close', '12'], make(['n']));
  await runRepo(['issue', 'label', '12', 'bug'], make(['no']));
  await runRepo(['pr', 'review', '7', '--approve'], make(['']));
  assert.equal(sent.length, 0, 'a no sends nothing');
  await assert.rejects(runRepo(['issue', 'comment', '12', '-m', 'hi'], make(null)), /confirm with --yes/);
  await assert.rejects(runRepo(['pr', 'review', '7'], make(null)), /--approve \| --changes/);
  await assert.rejects(runRepo(['pr', 'review', '7', '--approve', '--changes'], make(null)), /--approve \| --changes/);
  await assert.rejects(runRepo(['issue', 'close', '12', '--reason', 'wontfix', '--yes'], make(null)), /done or not-planned/);
  await assert.rejects(runRepo(['issue', 'label', '12', '--yes'], make(null)), /usage: issue label/);
  assert.equal(sent.length, 0);

  await runRepo(['issue', 'close', '12', '--reason', 'not-planned'], make(['y']));
  await runRepo(['issue', 'label', '12', 'Needs', 'Design', '--remove', '--yes'], make(null));
  await runRepo(['issue', 'assign', '12', '@me', '--yes'], make(null));
  await runRepo(['pr', 'review', '7', '--changes', '-m', 'add a test', '--yes'], make(null));
  await runRepo(['pr', 'list', '--review'], make(null));
  await runRepo(['issue', 'list', '--assigned'], make(null));
  await runRepo(['git', 'branch', 'compare', 'feature/a', '--with', 'dev'], make(null));
  assert.deepEqual(sent.map((s) => [s.m, s.p]), [
    ['issue.state', { ref: '12', to: 'not planned', yes: true }],
    ['issue.label', { ref: '12', change: 'remove', label: 'Needs Design', yes: true }],
    ['issue.assign', { ref: '12', change: 'add', who: '@me', yes: true }],
    ['pr.review', { ref: '7', verdict: 'changes', text: 'add a test', yes: true }],
    ['pr.list', { state: 'open', who: 'review' }],
    ['issue.list', { state: 'open', who: 'assigned' }],
    ['git.compare', { branch: 'feature/a', against: 'dev' }],
  ]);
  assert.match(lines.join('\n'), /feature\/a.*is 1 commit\(s\) ahead of dev and 0 behind/);
  assert.equal(await runRepo(['pr', 'checks', '7', '--failed'], make(null)), 0, 'no failed runs is a pass');
});

test('pr updates reads, can peek, and shows each change on its own line (issue 80)', async () => {
  const sent: { m: string; p: unknown }[] = [];
  const lines: string[] = [];
  const io = (): RepoIO => ({
    call: async <T>(m: string, p?: unknown) => {
      sent.push({ m, p });
      return { first: false, since: '2026-12-18T07:00:00Z', updates: [{ number: 12, title: 'Change 12', kind: 'check-failed', text: 'check failed: test', url: '' }] } as T;
    },
    out: (t) => lines.push(t), json: false, cwd: '/nowhere', who: { session: 's-test', agent: 'human' }, ask: null,
  });
  assert.equal(await runRepo(['pr', 'updates'], io()), 0);
  assert.equal(await runRepo(['pr', 'updates', '--peek'], io()), 0);
  assert.deepEqual(sent.map((s) => [s.m, s.p]), [['pr.updates', { peek: false }], ['pr.updates', { peek: true }]]);
  const text = lines.join('\n');
  assert.match(text, /since 2026-12-18T07:00:00Z/);
  assert.match(text, /#12\s+check failed: test\s+Change 12/);
  assert.match(text, /nothing was marked as seen/);
});
