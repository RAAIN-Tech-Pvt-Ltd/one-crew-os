import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workspacePaths } from '../src/core/paths.ts';
import { Supervisor } from '../src/core/daemon/supervisor.ts';
import { projectsCommand } from '../src/core/projects.ts';
import { runSetup } from '../src/core/setup.ts';
import { discoverProjects, findWorkspaceRoot } from '../src/core/workspace.ts';

/** A folder with files in it. Its settings go to a throwaway ONECREW_HOME, so the person's real settings are never touched. */
function workspace(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-projects-'));
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-home-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function registered(root: string): { name: string; command?: string }[] {
  const file = workspacePaths(root).config;
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).extraProjects ?? []) : [];
}

test('a folder with no script and no runner is not a project until it is registered', async () => {
  const root = workspace({ 'site/index.html': '<h1>hi</h1>' });
  assert.equal(discoverProjects(root, {}).some((p) => p.name === 'site'), false);
});

test('a registered project runs with its own command, with no package.json script', async () => {
  const root = workspace({ 'site/index.html': '<h1>hi</h1>' });
  const config = { extraProjects: [{ name: 'site', dir: join(root, 'site'), kind: 'scripts' as const, command: 'npm run serve' }] };
  const site = discoverProjects(root, config).find((p) => p.name === 'site');
  assert.ok(site, 'the registered project is listed');
  assert.equal(site.command, 'npm run serve');
  assert.equal(site.dir, join(root, 'site'));
});

test('add writes the settings and says how to start the project', async () => {
  const root = workspace({ 'site/index.html': '' });
  const r = await projectsCommand(['add', 'site', '--dir', 'site', '--command', 'npm run serve'], root, root);
  assert.equal(r.changed, true);
  assert.match(r.lines.join('\n'), /start it with: onecrew start site/);
  assert.deepEqual(registered(root).map((e) => [e.name, e.command]), [['site', 'npm run serve']]);
});

test('add refuses a request it cannot run, and writes nothing', async () => {
  const root = workspace({ 'site/index.html': '' });
  const cases: [string[], RegExp][] = [
    [['add', 'bad name', '--dir', 'site', '--command', 'x'], /not a usable name/],
    [['add', 'site', '--dir', 'site'], /needs --command/],
    [['add', 'site', '--dir', 'site', '--command', '   '], /needs --command/],
    [['add', 'site', '--dir', 'missing', '--command', 'x'], /there is no folder/],
    [['add', 'site', '--dir', 'site', '--command'], /needs a value/],
    [['add'], /needs a name/],
  ];
  for (const [args, reason] of cases) await assert.rejects(projectsCommand(args, root, root), reason, args.join(' '));
  assert.equal(existsSync(workspacePaths(root).config), false, 'no settings were written');
});

test('a name onecrew already finds, or one already registered, is refused', async () => {
  const root = workspace({ 'site/package.json': JSON.stringify({ scripts: { dev: 'node a.js' } }), 'site/a.js': '' });
  projectsCommand(['add', 'extra', '--dir', 'site', '--command', 'node a.js'], root, root);
  await assert.rejects(projectsCommand(['add', 'site', '--dir', 'site', '--command', 'x'], root, root), /already a project onecrew finds/);
  await assert.rejects(projectsCommand(['add', 'extra', '--dir', 'site', '--command', 'x'], root, root), /already registered/);
});

test('remove unregisters, and the same name can be added again later', async () => {
  const root = workspace({ 'site/index.html': '' });
  projectsCommand(['add', 'site', '--dir', 'site', '--command', 'npm run serve'], root, root);
  projectsCommand(['remove', 'site'], root, root);
  assert.deepEqual(registered(root), []);
  projectsCommand(['add', 'site', '--dir', 'site', '--command', 'npm run dev'], root, root);
  assert.deepEqual(registered(root).map((e) => e.command), ['npm run dev']);
});

test('remove refuses a project onecrew finds on its own', async () => {
  const root = workspace({ 'site/package.json': JSON.stringify({ scripts: { dev: 'node a.js' } }), 'site/a.js': '' });
  await assert.rejects(projectsCommand(['remove', 'site'], root, root), /is not a registered project/);
});

test('settings that are not valid JSON are refused, not replaced', async () => {
  const root = workspace({});
  mkdirSync(workspacePaths(root).dir, { recursive: true });
  writeFileSync(workspacePaths(root).config, '{ broken');
  await assert.rejects(projectsCommand(['add', 'site', '--dir', '.', '--command', 'x'], root, root), /cannot be read, so nothing goes by it/);
  assert.equal(readFileSync(workspacePaths(root).config, 'utf8'), '{ broken');
});

test('starting a registered project runs its own command in its folder, and it stops', async () => {
  const root = workspace({ 'site/index.html': '' });
  projectsCommand(['add', 'site', '--dir', 'site', '--command', 'node -e "setInterval(() => {}, 1000)"'], root, root);
  const sup = new Supervisor(root, workspacePaths(root), () => {});
  try {
    const started = await sup.start({ project: 'site', extra: [] });
    assert.equal(started.entry.state, 'running', JSON.stringify(started.entry));
    assert.equal(sup.projects().find((p) => p.name === 'site')?.command, 'node -e "setInterval(() => {}, 1000)"');
  } finally {
    await sup.stop(['site']);
  }
});

/** Answers each setup question by its text, so a test does not depend on the order the questions come in. */
function answering(root: string, extra: Record<string, string> = {}, yesNoAnswers: string[] = []): (q: string) => Promise<string> {
  const yn = [...yesNoAnswers];
  return async (q: string) => {
    if (q.startsWith('Press Enter to use this folder')) return root;
    if (/\(y\/n, Enter = (yes|no)\) $/.test(q)) return yn.shift() ?? '';
    for (const [key, value] of Object.entries(extra)) if (q.includes(key)) return value;
    return '';
  };
}

test('setup says when nothing runnable is found, skips the project steps, and still saves', async () => {
  const root = workspace({ 'notes/readme.txt': 'no scripts here' });
  const said: string[] = [];
  const result = await runSetup(
    { say: (t) => said.push(t), ask: answering(root) },
    { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } as never },
  );
  const text = said.join('\n');
  assert.match(text, /We found nothing to run in /);
  assert.match(text, /Skipped: there is nothing to run yet/);
  assert.match(text, /onecrew projects add <name> --dir <folder> --command/);
  assert.ok(result, 'setup still saves the workspace');
  assert.deepEqual(result.config.defaultProjects ?? [], []);
  assert.deepEqual(result.config.autoStart ?? [], []);
});

test('setup can register a project during the runnable step', async () => {
  const root = workspace({ 'site/index.html': '' });
  const said: string[] = [];
  const result = await runSetup(
    { say: (t) => said.push(t), ask: answering(root, { 'Which folder is it': 'site', 'start command': 'npm run serve' }, ['y', 'n']) },
    { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } as never },
  );
  const text = said.join('\n');
  assert.match(text, /added site: npm run serve/, text);
  assert.ok(result, 'setup saves');
  assert.ok(result.config.extraProjects?.some((e) => e.name === 'site' && e.command === 'npm run serve'));
});

test('a repository with no projects is its own workspace, not the folder above it that has projects', async () => {
  const parent = workspace({ 'package.json': JSON.stringify({ scripts: { dev: 'node a.js' } }), 'a.js': '' });
  const child = join(parent, 'new-repo');
  mkdirSync(join(child, '.git'), { recursive: true });
  assert.equal(findWorkspaceRoot(child), child);
});

test('projects list shows every project in this workspace with status, path, size and time', async () => {
  const root = workspace({ 'web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'node a.js' } }), 'api/dev-run.ps1': '# Starts the api\nnode server.js\n', 'api/dev-run.sh': '#!/bin/sh\nnode server.js\n' });
  const r = await projectsCommand(['list'], root, root);
  const text = r.lines.join('\n');
  assert.match(text, /project\s+status\s+how it starts\s+path\s+size\s+time/);
  assert.match(text, /web\s+not started\s+npm run dev/);
  assert.match(text, /api\s+not started\s+dev-run script/);
  assert.match(text, /\d+(\.\d+)? (B|KB|MB)/, 'the source size is shown');
  assert.match(text, /—/, 'a project that never ran has no time');
  assert.equal(r.changed, false);
  const bare = await projectsCommand([], root, root);
  assert.deepEqual(bare.lines, r.lines, 'bare onecrew projects lists the same');
});

test('projects list stays inside the workspace and skips folders that are their own repository', async () => {
  const root = workspace({ 'web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'node a.js' } }) });
  mkdirSync(join(root, 'other', '.git'), { recursive: true });
  writeFileSync(join(root, 'other', 'package.json'), JSON.stringify({ name: 'other', scripts: { dev: 'node b.js' } }));
  const r = await projectsCommand(['list'], root, root);
  assert.doesNotMatch(r.lines.join('\n'), /other/, 'a nested repository is its own workspace, not a project here');
});

test('projects list --json gives stable named fields, and an empty workspace gives an empty array', async () => {
  const root = workspace({ 'web/package.json': JSON.stringify({ name: 'web', scripts: { dev: 'node a.js' } }) });
  const rows = JSON.parse((await projectsCommand(['list'], root, root, true)).lines.join('\n'));
  assert.deepEqual(Object.keys(rows[0]), ['name', 'kind', 'status', 'startsWith', 'path', 'size', 'uptime']);
  assert.equal(rows[0].name, 'web');
  assert.equal(rows[0].status, 'not started');
  const empty = workspace({});
  assert.equal((await projectsCommand(['list'], empty, empty, true)).lines.join(''), '[]');
});
