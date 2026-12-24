import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectCommands, suggestCommands } from '../src/core/toolchain.ts';
import { execute } from '../src/ui/commands.ts';

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-toolchain-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const commands = (dir: string) => suggestCommands(dir).map((s) => s.command);

test('a repository with package-lock.json and a compose file offers npm ci and docker compose up', () => {
  const dir = folder({ 'package.json': '{}', 'package-lock.json': '{}', 'compose.yaml': 'services: {}' });
  const got = commands(dir);
  assert.ok(got.includes('npm ci') && got.includes('docker compose up'), got.join(', '));
  assert.ok(!got.includes('npm install'), 'a lockfile means a clean install');
});

test('each toolchain is found from its own files', () => {
  assert.deepEqual(commands(folder({ 'package.json': '{}' })), ['npm install']);
  assert.deepEqual(commands(folder({ 'package.json': '{}', 'pnpm-lock.yaml': '' })), ['pnpm install --frozen-lockfile']);
  assert.deepEqual(commands(folder({ 'package.json': '{}', 'yarn.lock': '' })), ['yarn install --immutable']);
  assert.deepEqual(commands(folder({ 'pubspec.yaml': 'name: app' })), ['flutter pub get', 'flutter doctor', 'flutter test']);
  assert.deepEqual(commands(folder({ 'pyproject.toml': '', 'uv.lock': '' })), ['uv sync']);
  assert.deepEqual(commands(folder({ 'pyproject.toml': '' })), ['pip install -e .']);
  assert.deepEqual(commands(folder({ 'App.csproj': '<Project/>' })), ['dotnet restore', 'dotnet build', 'dotnet test']);
  assert.deepEqual(commands(folder({ 'go.mod': 'module x' })), ['go mod download', 'go build ./...', 'go test ./...']);
  assert.deepEqual(commands(folder({ 'Cargo.toml': '' })), ['cargo build', 'cargo check', 'cargo test']);
  assert.deepEqual(commands(folder({ 'README.md': 'nothing here' })), []);
  assert.deepEqual(commands(join(tmpdir(), 'onecrew-no-such-folder')), []);
});

test('a project adds its own commands in .onecrew/commands.json, and a bad file is an error, not silence', () => {
  const dir = folder({ 'package.json': '{}', 'package-lock.json': '{}', '.onecrew/commands.json': JSON.stringify({ commands: [{ command: 'make seed', description: 'load sample data' }, { command: 'npm ci', description: 'our own wording' }] }) });
  const got = suggestCommands(dir);
  assert.deepEqual(got.filter((s) => s.toolchain === 'project').map((s) => s.command), ['make seed', 'npm ci']);
  assert.equal(got.filter((s) => s.command === 'npm ci').length, 1, 'the project entry replaces the detected one');
  assert.equal(got.find((s) => s.command === 'npm ci')?.description, 'our own wording');
  assert.throws(() => suggestCommands(folder({ '.onecrew/commands.json': '{nope' })), /not valid JSON/);
  assert.throws(() => suggestCommands(folder({ '.onecrew/commands.json': '{}' })), /needs a "commands" list/);
  assert.throws(() => suggestCommands(folder({ '.onecrew/commands.json': '{"commands":[{"command":"a\\nb"}]}' })), /entry 1 needs a "command" on one line/);
  assert.deepEqual(detectCommands(folder({ '.onecrew/commands.json': '{nope' })), [], 'detection alone ignores the project file');
});

test('the commands verb lists them and runs nothing', async () => {
  const dir = folder({ 'package.json': '{}', 'package-lock.json': '{}', '.onecrew/commands.json': '{bad' });
  const status = { root: dir, git: { branch: 'main', ahead: 0, behind: 0, changes: 0 }, repos: [], projects: [{ name: 'web', dirName: 'web', dir, kind: 'scripts', reload: false, gitChanged: 0 }], entries: [], defaultProjects: [], autoStart: [], autoStartOnOpen: false, startOptions: {}, daemon: { pid: 1, startedAt: 0, version: 'x' } };
  const called: string[] = [];
  const said: string[] = [];
  const ctx = { client: { call: async (m: string) => { called.push(m); return status; } } as never, out: (t: string) => { said.push(t); }, interactive: false, json: false, ask: null, quit: () => undefined };
  await execute('commands', ctx);
  assert.deepEqual([...new Set(called)], ['status'], `only reads the status: ${called.join(', ')}`);
  const text = said.join('\n');
  assert.match(text, /npm ci\s+node\s+clean install/);
  assert.match(text, /commands\.json is not valid JSON/, 'a broken project file is shown');
  assert.match(text, /nothing runs by itself/);
  called.length = 0; said.length = 0;
  await execute('commands nope', ctx);
  assert.match(said.join('\n'), /no project named 'nope'/);
  said.length = 0;
  await execute('commands web', { ...ctx, json: true });
  assert.equal(JSON.parse(said.join('\n'))[0].commands[0].command, 'npm ci');
});
