// Starter files and launchers: the right path and contents per platform, a dry run that writes nothing, and no silent overwrite.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launcher, launcherFolder, plan, starterCommand, type Env } from '../src/core/starter.ts';

const tree = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? tree(join(dir, n)).map((f) => join(n, f)) : [n])).sort();
const sandbox = (): { root: string; home: string; clean: () => void; env: (p: Env['platform']) => Env } => {
  const base = mkdtempSync(join(tmpdir(), 'crew-starter-'));
  const root = join(base, 'proj'); const home = join(base, 'home');
  mkdirSync(root); mkdirSync(home);
  writeFileSync(join(root, 'package.json'), '{}');
  return { root, home, clean: () => rmSync(base, { recursive: true, force: true }), env: (platform) => ({ platform, home, appData: join(home, 'AppData', 'Roaming') }) };
};

test('each platform builds its launcher path and contents, for every target', () => {
  const s = sandbox();
  try {
    const win = s.env('win32');
    assert.equal(launcher(s.root, 'desktop', win).path, join(s.home, 'Desktop', 'OneCrew.cmd'));
    assert.equal(launcher(s.root, 'startmenu', win).path, join(s.home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'OneCrew.cmd'));
    assert.equal(launcher(s.root, 'project', win).content, `@echo off\r\nrem Opens the onecrew deck for this project.\r\ncd /d "${s.root}"\r\ncall onecrew deck\r\nif errorlevel 1 pause\r\n`);
    const mac = s.env('darwin');
    assert.equal(launcher(s.root, 'startmenu', mac).path, join(s.home, 'Applications', 'OneCrew.command'));
    assert.equal(launcher(s.root, 'desktop', mac).content, `#!/bin/sh\n# Opens the onecrew deck for this project.\ncd "${s.root}" || exit 1\nexec onecrew deck\n`);
    const linux = { ...s.env('linux'), icon: '/opt/onecrew/brand-icon.png' };
    assert.equal(launcher(s.root, 'startmenu', linux).path, join(s.home, '.local', 'share', 'applications', 'onecrew.desktop'));
    const desktop = launcher(s.root, 'desktop', linux).content;
    assert.match(desktop, /^\[Desktop Entry\]\nType=Application\nName=OneCrew\n/);
    assert.match(desktop, new RegExp(`Exec=sh -c 'cd "${s.root.replace(/[/\\]/g, '.')}" && onecrew deck'`));
    assert.match(desktop, /Terminal=true\nIcon=\/opt\/onecrew\/brand-icon\.png\n$/);
    assert.equal(launcherFolder({ folder: join(s.home, 'tools') }, s.root, linux), join(s.home, 'tools'));
    // starter files: the editor tasks file, the readme, and a run script that fits the platform and the project kind
    const names = (env: Env) => plan(s.root, [], env).map((e) => e.path.slice(s.root.length + 1).replace(/\\/g, '/')).sort();
    const files = names(linux);
    assert.deepEqual(files, ['.vscode/tasks.json', 'onecrew.md', 'run.sh']);
    assert.deepEqual(names(win), ['.vscode/tasks.json', 'onecrew.md', 'run.cmd']);
    assert.match(plan(s.root, [], linux).find((e) => e.path.endsWith('onecrew.md'))!.content, /node project\. Before the first run: `npm install`/);
    const tasks = JSON.parse(plan(s.root, [], linux).find((e) => e.path.endsWith('tasks.json'))!.content) as { tasks: { label: string }[] };
    assert.deepEqual(tasks.tasks.map((t) => t.label), ['onecrew: deck', 'onecrew: start everything', 'onecrew: checks']);
  } finally { s.clean(); }
});

test('the dry run lists every path and writes nothing', () => {
  const s = sandbox();
  try {
    const before = tree(s.home).concat(tree(s.root));
    const r = starterCommand(['plan', '--target', 'project', '--target', 'desktop'], s.root, s.env('linux'));
    assert.equal(r.code, 0);
    assert.ok(r.lines.some((l) => l.includes(join(s.root, '.vscode', 'tasks.json'))));
    assert.ok(r.lines.some((l) => l.includes(join(s.home, 'Desktop', 'onecrew.desktop'))));
    assert.ok(r.lines.at(-1)!.startsWith('Nothing was written'));
    assert.deepEqual(tree(s.home).concat(tree(s.root)), before, 'a filesystem diff shows no change');
    assert.deepEqual(starterCommand([], s.root, s.env('linux')).lines, starterCommand(['plan'], s.root, s.env('linux')).lines, 'plan is the default');
  } finally { s.clean(); }
});

test('an existing different file stops the run for confirmation, and only a named file is replaced', () => {
  const s = sandbox();
  try {
    const env = s.env('linux');
    writeFileSync(join(s.root, 'onecrew.md'), 'my own notes\n');
    const refused = starterCommand(['apply'], s.root, env);
    assert.equal(refused.code, 2);
    assert.match(refused.lines[0]!, /onecrew\.md exists and is different\. Nothing was written\./);
    assert.deepEqual(tree(s.root), ['onecrew.md', 'package.json'], 'nothing else was written either');
    assert.equal(readFileSync(join(s.root, 'onecrew.md'), 'utf8'), 'my own notes\n');
    const other = starterCommand(['apply', '--overwrite', join(s.root, 'other.md')], s.root, env);
    assert.equal(other.code, 2, 'naming a different file is not confirmation');
    const ok = starterCommand(['apply', '--overwrite', join(s.root, 'onecrew.md')], s.root, env);
    assert.equal(ok.code, 0);
    assert.match(readFileSync(join(s.root, 'onecrew.md'), 'utf8'), /Working here with OneCrew/);
    assert.ok(ok.lines.some((l) => l.startsWith('replaced ')));
    // writing again is a no-op
    assert.ok(starterCommand(['apply'], s.root, env).lines.every((l) => l.endsWith('is already there.')));
  } finally { s.clean(); }
});

test('remove deletes only what is still exactly as written', () => {
  const s = sandbox();
  try {
    const env = s.env('darwin');
    starterCommand(['apply', '--target', 'desktop'], s.root, env);
    assert.ok(tree(s.home).includes(join('Desktop', 'OneCrew.command')));
    writeFileSync(join(s.root, 'run.sh'), '#!/bin/sh\necho mine\n');
    const r = starterCommand(['remove', '--target', 'desktop'], s.root, env);
    assert.ok(r.lines.some((l) => /run\.sh was changed since it was written, so it was left alone\./.test(l)));
    assert.deepEqual(tree(s.home), [], 'the launcher is gone');
    assert.deepEqual(tree(s.root), ['package.json', 'run.sh'], 'the edited file and the project file remain');
  } finally { s.clean(); }
});
