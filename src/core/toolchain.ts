import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** A command a project's toolchain commonly needs. It is shown, never run: the person chooses. */
export interface Suggestion {
  toolchain: string;
  command: string;
  description: string;
}

type Has = (file: string) => boolean;

/** What each toolchain offers, by the files that reveal it. Order is the order shown. */
const RULES: { toolchain: string; when: (has: Has, any: (re: RegExp) => boolean) => boolean; commands: (has: Has) => [string, string][] }[] = [
  {
    toolchain: 'node',
    when: (has) => has('package.json'),
    commands: (has) => {
      if (has('pnpm-lock.yaml')) return [['pnpm install --frozen-lockfile', 'install exactly what the lockfile says']];
      if (has('yarn.lock')) return [['yarn install --immutable', 'install exactly what the lockfile says']];
      if (has('bun.lock') || has('bun.lockb')) return [['bun install --frozen-lockfile', 'install exactly what the lockfile says']];
      if (has('package-lock.json')) return [['npm ci', 'clean install exactly what the lockfile says']];
      return [['npm install', 'install the dependencies (no lockfile yet)']];
    },
  },
  {
    toolchain: 'flutter',
    when: (has) => has('pubspec.yaml'),
    commands: () => [['flutter pub get', 'fetch the packages'], ['flutter doctor', 'check the Flutter toolchain and connected devices'], ['flutter test', 'run the tests']],
  },
  {
    toolchain: 'python',
    when: (has) => has('pyproject.toml'),
    commands: (has) => (has('uv.lock') ? [['uv sync', 'create the environment from the lockfile']] : has('poetry.lock') ? [['poetry install', 'install from the lockfile']] : [['pip install -e .', 'install the project in editable mode']]),
  },
  {
    toolchain: 'docker',
    when: (has) => has('docker-compose.yml') || has('docker-compose.yaml') || has('compose.yml') || has('compose.yaml'),
    commands: () => [['docker compose up', 'start the services in this compose file'], ['docker compose ps', 'show which services are running'], ['docker compose down', 'stop and remove them']],
  },
  {
    toolchain: 'dotnet',
    when: (_has, any) => any(/\.(csproj|sln|slnx)$/i),
    commands: () => [['dotnet restore', 'fetch the packages'], ['dotnet build', 'compile'], ['dotnet test', 'run the tests']],
  },
  {
    toolchain: 'go',
    when: (has) => has('go.mod'),
    commands: () => [['go mod download', 'fetch the modules'], ['go build ./...', 'compile every package'], ['go test ./...', 'run the tests']],
  },
  {
    toolchain: 'rust',
    when: (has) => has('Cargo.toml'),
    commands: () => [['cargo build', 'compile'], ['cargo check', 'typecheck without building'], ['cargo test', 'run the tests']],
  },
];

/** Where a project adds its own commands. */
export const PROJECT_COMMANDS = join('.onecrew', 'commands.json');

/** The commands a project can add for itself: `{ "commands": [{ "command": "make seed", "description": "load sample data" }] }`. */
export function projectCommands(dir: string): Suggestion[] {
  const file = join(dir, PROJECT_COMMANDS);
  if (!existsSync(file)) return [];
  let data: unknown;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${PROJECT_COMMANDS} is not valid JSON: ${(e as Error).message}`); }
  const list = (data as { commands?: unknown })?.commands;
  if (!Array.isArray(list)) throw new Error(`${PROJECT_COMMANDS} needs a "commands" list of { "command", "description" }`);
  return list.map((item, i) => {
    const { command, description } = (item ?? {}) as Record<string, unknown>;
    if (typeof command !== 'string' || !command.trim() || /[\r\n]/.test(command)) throw new Error(`${PROJECT_COMMANDS}: entry ${i + 1} needs a "command" on one line`);
    if (description !== undefined && typeof description !== 'string') throw new Error(`${PROJECT_COMMANDS}: entry ${i + 1} has a "description" that is not text`);
    return { toolchain: 'project', command: command.trim(), description: (description ?? '').trim() };
  });
}

/** The commands this folder's toolchains offer, found from its file names alone. */
export function detectCommands(dir: string): Suggestion[] {
  const names = new Set(existsSync(dir) ? readdirSync(dir) : []);
  const has: Has = (file) => names.has(file);
  const any = (re: RegExp) => [...names].some((n) => re.test(n));
  return RULES.filter((r) => r.when(has, any)).flatMap((r) => r.commands(has).map(([command, description]) => ({ toolchain: r.toolchain, command, description })));
}

/** The detected commands, then the ones the project added (which replace a detected command of the same text). Throws on a bad `.onecrew/commands.json`. */
export function suggestCommands(dir: string): Suggestion[] {
  const own = detectCommands(dir);
  const added = projectCommands(dir);
  const taken = new Set(added.map((s) => s.command));
  return [...own.filter((s) => !taken.has(s.command)), ...added];
}
