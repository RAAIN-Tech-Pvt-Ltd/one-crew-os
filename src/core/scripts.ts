/**
 * Finds what a project can run, the way an editor's task picker does, without asking the project to change:
 *   package.json scripts (npm, pnpm, yarn, bun, chosen by lockfile)   .vscode/tasks.json   Makefile   justfile
 *   composer.json scripts   local script files in scripts/, bin/, tools/ (.ps1 .cmd .bat .sh .mjs .js .py)
 *   standard commands for Cargo, Go, .NET (each program of a solution), Flutter, Django, Docker Compose and a database
 *   project's server, labeled `standard` because the project did not declare them.
 * Everything is read from files; nothing is executed while discovering.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import type { Platform } from './contract.ts';
import { platformOf } from './contract.ts';
import { databaseService, dotnetApps, dotnetRunnable, isDatabaseFolder } from './stacks.ts';

export type ScriptSource = 'npm' | 'vscode' | 'make' | 'just' | 'composer' | 'deno' | 'task' | 'file' | 'standard';

export interface ScriptDef {
  name: string;
  source: ScriptSource;
  /** Full command line, run through the shell in `cwd`. */
  command: string;
  cwd: string;
  /** Where it was read from (relative to the project). */
  from: string;
  /** A one-line description: the script body, a comment, or the VS Code task's label. */
  detail: string;
  /** Looks like a long-running server or watcher rather than something that ends. */
  service: boolean;
}

export interface DiscoverOptions {
  plat?: Platform;
  hasBash?: boolean;
  env?: NodeJS.ProcessEnv;
}

const SERVICE_NAME = /^(dev|start|serve|server|watch|storybook|preview|run|debug)($|[:._-])|(^|[:._-])(dev|serve|watch)$/i;
const SERVICE_BODY = /(--watch|\bnodemon\b|\bvite\b(?!\s+build|\.config)|\bnext dev\b|webpack serve|webpack-dev-server|\bng serve\b|flask run|\buvicorn\b|runserver|\bnpm start\b|tsc -w)/i;

/** The order `start` prefers when a project has no dev-run contract. */
export const START_PREFERENCE = ['dev', 'start', 'serve', 'watch', 'develop', 'run'];

/** `web:build` builds the web and ends; only what comes last in a name says what it does. */
const ENDS = /[:._-](build|bundle|check|test|lint|format|typecheck|clean|install|deploy|publish|release)$/i;

export function isService(name: string, body: string): boolean {
  if (ENDS.test(name) && !SERVICE_BODY.test(body)) return false;
  return SERVICE_NAME.test(name) || SERVICE_BODY.test(body);
}

export function discoverScripts(dir: string, opts: DiscoverOptions = {}): ScriptDef[] {
  const abs = resolve(dir);
  const plat = opts.plat ?? platformOf();
  const out: ScriptDef[] = [];
  out.push(...npmScriptsOf(abs));
  out.push(...vscodeTasks(abs, plat, opts.env ?? process.env));
  out.push(...makeTargets(abs));
  out.push(...justRecipes(abs));
  out.push(...composerScripts(abs));
  out.push(...denoTasks(abs));
  out.push(...taskfileTasks(abs));
  out.push(...scriptFiles(abs, plat, opts.hasBash ?? defaultHasBash(plat)));
  out.push(...standardCommands(abs, plat));
  return dedupe(out);
}

/** Later sources never replace an earlier script of the same name; the project's own declarations come first. */
function dedupe(list: ScriptDef[]): ScriptDef[] {
  const seen = new Set<string>();
  const out: ScriptDef[] = [];
  for (const s of list) {
    const key = s.name.toLowerCase();
    if (seen.has(key)) {
      out.push({ ...s, name: `${s.source}:${s.name}` });
      continue;
    }
    seen.add(key);
    out.push(s);
  }
  return out;
}

export function pickStartScript(scripts: ScriptDef[]): ScriptDef | null {
  for (const want of START_PREFERENCE) {
    const hit = scripts.find((s) => s.name.toLowerCase() === want && s.source !== 'standard');
    if (hit) return hit;
  }
  // A declared service first; otherwise a standard command, which is only a service when the project's nature says it runs.
  return scripts.find((s) => s.service && s.source !== 'standard') ?? scripts.find((s) => s.service) ?? null;
}

// ---- package.json ------------------------------------------------------------------------------------------------

export function packageManager(dir: string): 'pnpm' | 'yarn' | 'bun' | 'npm' {
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock'))) return 'bun';
  return 'npm';
}

function npmScriptsOf(dir: string): ScriptDef[] {
  const pkg = readJson(join(dir, 'package.json')) as { scripts?: Record<string, string> } | null;
  if (!pkg?.scripts || typeof pkg.scripts !== 'object') return [];
  const pm = packageManager(dir);
  return Object.entries(pkg.scripts)
    .filter(([name, body]) => typeof body === 'string' && !/^(pre|post)[a-z]/.test(name) && /^[\w:.@/-]+$/.test(name))
    .map(([name, body]) => ({
      name, source: 'npm' as const, command: pm === 'yarn' ? `yarn ${name}` : `${pm} run ${name}`, cwd: dir, from: 'package.json',
      detail: body, service: isService(name, body),
    }));
}

// ---- VS Code tasks.json ------------------------------------------------------------------------------------------

/** JSON with comments and trailing commas, as VS Code writes it. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i] as string;
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') { inString = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += c;
    i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

interface VsTask {
  label?: string;
  taskName?: string;
  type?: string;
  command?: string;
  script?: string;
  args?: (string | { value?: string })[];
  options?: { cwd?: string };
  isBackground?: boolean;
  windows?: Partial<VsTask>;
  linux?: Partial<VsTask>;
  osx?: Partial<VsTask>;
  group?: unknown;
}

function vscodeTasks(dir: string, plat: Platform, env: NodeJS.ProcessEnv): ScriptDef[] {
  const file = join(dir, '.vscode', 'tasks.json');
  if (!existsSync(file)) return [];
  let doc: { tasks?: VsTask[] };
  try {
    doc = parseJsonc(readFileSync(file, 'utf8')) as { tasks?: VsTask[] };
  } catch {
    return [];
  }
  // The passed platform decides Windows overrides; Platform cannot tell macOS from Linux, so the host does.
  const os = plat === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
  const out: ScriptDef[] = [];
  for (const raw of doc.tasks ?? []) {
    const task: VsTask = { ...raw, ...(raw[os as 'windows' | 'linux' | 'osx'] ?? {}) };
    const label = task.label ?? task.taskName;
    if (!label) continue;
    let command: string | undefined;
    if (task.type === 'npm' && task.script) command = `${packageManager(dir)} run ${task.script}`;
    else if (task.command) {
      const args = (task.args ?? []).map((a) => (typeof a === 'string' ? a : a.value ?? '')).map((a) => substitute(a, dir, env));
      command = [substitute(task.command, dir, env), ...args.map(shellQuote)].join(' ');
    }
    if (!command || command.includes('${')) continue;
    const cwd = task.options?.cwd ? resolve(dir, substitute(task.options.cwd, dir, env)) : dir;
    if (task.options?.cwd?.includes('${')) continue;
    out.push({ name: label, source: 'vscode', command, cwd, from: '.vscode/tasks.json', detail: command, service: Boolean(task.isBackground) || isService(label, command) });
  }
  return out;
}

function substitute(text: string, dir: string, env: NodeJS.ProcessEnv): string {
  return text
    .replace(/\$\{(workspaceFolder|workspaceRoot|cwd)\}/g, dir)
    .replace(/\$\{workspaceFolderBasename\}/g, basename(dir))
    .replace(/\$\{env:([^}]+)\}/g, (_m, k: string) => env[k] ?? '${env:' + k + '}')
    .replace(/\$\{pathSeparator\}/g, process.platform === 'win32' ? '\\' : '/');
}

function shellQuote(arg: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
}

// ---- Makefile, justfile, composer ---------------------------------------------------------------------------------

function makeTargets(dir: string): ScriptDef[] {
  const file = ['Makefile', 'makefile', 'GNUmakefile'].map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!file) return [];
  const out: ScriptDef[] = [];
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?![=:])\s*[^#]*?(?:##\s*(.*))?$/.exec(lines[i] ?? '');
    if (!m || !m[1] || m[1].startsWith('.')) continue;
    const before = /^##\s*(.*)$/.exec(lines[i - 1] ?? '')?.[1];
    out.push({ name: m[1], source: 'make', command: `make ${m[1]}`, cwd: dir, from: basename(file), detail: m[2] ?? before ?? `make ${m[1]}`, service: isService(m[1], '') });
  }
  return out;
}

function justRecipes(dir: string): ScriptDef[] {
  const file = ['justfile', 'Justfile', '.justfile'].map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!file) return [];
  const out: ScriptDef[] = [];
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^@?([A-Za-z_][\w-]*)(?:\s+[^:\n]*)?:(?!=)/.exec(lines[i] ?? '');
    if (!m || !m[1] || ['set', 'alias', 'export', 'import', 'mod'].includes(m[1])) continue;
    const doc = /^#\s*(.*)$/.exec(lines[i - 1] ?? '')?.[1];
    out.push({ name: m[1], source: 'just', command: `just ${m[1]}`, cwd: dir, from: basename(file), detail: doc ?? `just ${m[1]}`, service: isService(m[1], '') });
  }
  return out;
}

function composerScripts(dir: string): ScriptDef[] {
  const pkg = readJson(join(dir, 'composer.json')) as { scripts?: Record<string, unknown> } | null;
  if (!pkg?.scripts) return [];
  return Object.entries(pkg.scripts)
    .filter(([name]) => !/^(pre|post)-/.test(name))
    .map(([name, body]) => ({
      name, source: 'composer' as const, command: `composer run ${name}`, cwd: dir, from: 'composer.json',
      detail: Array.isArray(body) ? body.join(' && ') : String(body), service: isService(name, String(body)),
    }));
}

// ---- local script files -------------------------------------------------------------------------------------------

// A command names its file from the project's folder, where it runs: it is written into settings other computers read.
const SCRIPT_DIRS = ['scripts', 'script', 'bin', 'tools'];
const WIN_RUNNERS: Record<string, (f: string) => string> = {
  '.ps1': (f) => `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "${f}"`,
  '.cmd': (f) => `"${f}"`,
  '.bat': (f) => `"${f}"`,
  '.mjs': (f) => `node "${f}"`,
  '.cjs': (f) => `node "${f}"`,
  '.js': (f) => `node "${f}"`,
  '.py': (f) => `python "${f}"`,
  '.sh': (f) => `bash "${f}"`,
};
const POSIX_RUNNERS: Record<string, (f: string) => string> = {
  '.sh': (f) => `bash "${f}"`,
  '.mjs': (f) => `node "${f}"`,
  '.cjs': (f) => `node "${f}"`,
  '.js': (f) => `node "${f}"`,
  '.py': (f) => `python3 "${f}"`,
};

function defaultHasBash(plat: Platform): boolean {
  if (plat === 'posix') return true;
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  return existsSync(join(pf, 'Git', 'bin', 'bash.exe'));
}

function scriptFiles(dir: string, plat: Platform, hasBash: boolean): ScriptDef[] {
  const runners = plat === 'win32' ? WIN_RUNNERS : POSIX_RUNNERS;
  const order = plat === 'win32' ? ['.ps1', '.cmd', '.bat', '.mjs', '.cjs', '.js', '.py', '.sh'] : ['.sh', '.mjs', '.cjs', '.js', '.py'];
  const found = new Map<string, ScriptDef>();
  for (const d of SCRIPT_DIRS) {
    const sd = join(dir, d);
    let names: string[];
    try {
      if (!statSync(sd).isDirectory()) continue;
      names = readdirSync(sd).sort();
    } catch {
      continue;
    }
    for (const file of names) {
      const ext = extname(file).toLowerCase();
      const run = runners[ext];
      if (!run || file.startsWith('.') || file.startsWith('_') || (ext === '.sh' && !hasBash)) continue;
      const full = join(sd, file);
      try { if (!statSync(full).isFile()) continue; } catch { continue; }
      const stem = basename(file, extname(file));
      const name = d === 'scripts' || d === 'script' ? stem : `${d}/${stem}`;
      const have = found.get(name);
      if (have && order.indexOf(extname(have.from).toLowerCase()) <= order.indexOf(ext)) continue;
      const detail = describeFile(full);
      found.set(name, { name, source: 'file', command: run(`${d}/${file}`), cwd: dir, from: join(d, file), detail: detail || file, service: isService(stem, '') });
    }
  }
  return [...found.values()];
}

/** The first comment line of a script file: .SYNOPSIS for PowerShell, the leading `#`/`//`/`*` comment otherwise. */
export function describeFile(file: string): string {
  let text: string;
  try {
    text = readFileSync(file, 'utf8').slice(0, 2500);
  } catch {
    return '';
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const syn = lines.findIndex((l) => /^\.SYNOPSIS/i.test(l));
  if (syn >= 0) return (lines.slice(syn + 1).find((l) => l && !l.startsWith('.')) ?? '').slice(0, 140);
  for (const l of lines) {
    if (!l || l.startsWith('#!') || l === '<#' || l === '/**' || l === '/*' || l === '#') continue;
    const m = /^(?:#|\/\/|\*|\/\*\*?|REM|::)\s*(.+)$/i.exec(l);
    if (m?.[1]) return m[1].replace(/\*\/$/, '').trim().slice(0, 140);
    if (/^(param|import|const|let|var|set|@echo|echo|use strict|"use strict")/i.test(l) || !/^(#|\/\/|\*|\/\*|REM|::)/i.test(l)) break;
  }
  return '';
}

// ---- standard commands --------------------------------------------------------------------------------------------

/** `deno.json` / `deno.jsonc` tasks. */
function denoTasks(dir: string): ScriptDef[] {
  const file = ['deno.json', 'deno.jsonc'].map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!file) return [];
  let doc: { tasks?: Record<string, string | { command?: string }> };
  try { doc = parseJsonc(readFileSync(file, 'utf8')) as typeof doc; } catch { return []; }
  return Object.entries(doc.tasks ?? {}).filter(([n]) => /^[\w:.@/-]+$/.test(n)).map(([name, body]) => {
    const text = typeof body === 'string' ? body : body.command ?? '';
    return { name, source: 'deno' as const, command: `deno task ${name}`, cwd: dir, from: basename(file), detail: text, service: isService(name, text) };
  });
}

/** `Taskfile.yml` (go-task): the top-level names under `tasks:`, with their `desc`. */
function taskfileTasks(dir: string): ScriptDef[] {
  const file = ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml'].map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!file) return [];
  const out: ScriptDef[] = [];
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  let inTasks = false;
  let current: ScriptDef | null = null;
  for (const line of lines) {
    if (/^tasks:\s*$/.test(line)) { inTasks = true; continue; }
    if (inTasks && /^\S/.test(line)) break;
    const m = inTasks ? /^ {2}([\w:.-]+):\s*$/.exec(line) : null;
    if (m?.[1]) { current = { name: m[1], source: 'task', command: `task ${m[1]}`, cwd: dir, from: basename(file), detail: `task ${m[1]}`, service: isService(m[1], '') }; out.push(current); continue; }
    const d = current ? /^ {4}desc:\s*['"]?(.+?)['"]?\s*$/.exec(line) : null;
    if (d?.[1] && current) current.detail = d[1];
  }
  return out;
}

function standardCommands(dir: string, plat: Platform): ScriptDef[] {
  const std = (name: string, command: string, why: string, service = false): ScriptDef => ({
    name, source: 'standard', command, cwd: dir, from: why, detail: command, service,
  });
  const out: ScriptDef[] = [];
  const names = topLevel(dir);
  const win = plat === 'win32';
  const gradleFile = ['build.gradle.kts', 'build.gradle'].find((f) => names.includes(f));
  const gradleText = gradleFile ? readFileSync(join(dir, gradleFile), 'utf8') : '';
  if (existsSync(join(dir, 'gradlew')) || existsSync(join(dir, 'gradlew.bat'))) {
    const g = win ? 'gradlew.bat' : './gradlew';
    out.push(std('gradle-build', `${g} build`, 'gradlew'), std('gradle-test', `${g} test`, 'gradlew'));
    out.push(...gradleStarts(g, gradleText, gradleFile ?? 'gradlew', dir));
  } else if (gradleFile) {
    out.push(std('gradle-build', 'gradle build', gradleFile), std('gradle-test', 'gradle test', gradleFile), ...gradleStarts('gradle', gradleText, gradleFile, dir));
  }
  if (names.includes('pom.xml')) {
    const m = existsSync(join(dir, win ? 'mvnw.cmd' : 'mvnw')) ? (win ? 'mvnw.cmd' : './mvnw') : 'mvn';
    const pom = readFileSync(join(dir, 'pom.xml'), 'utf8');
    out.push(std('maven-build', `${m} package`, 'pom.xml'), std('maven-test', `${m} test`, 'pom.xml'));
    if (/spring-boot-maven-plugin/.test(pom)) out.push(std('spring-boot-run', `${m} spring-boot:run`, 'pom.xml', true));
    else if (/quarkus-maven-plugin/.test(pom)) out.push(std('quarkus-dev', `${m} quarkus:dev`, 'pom.xml', true));
    else if (/micronaut-maven-plugin/.test(pom)) out.push(std('micronaut-run', `${m} mn:run`, 'pom.xml', true));
  }
  if (names.includes('Gemfile')) out.push(std('bundle-install', 'bundle install', 'Gemfile'), std('ruby-test', names.includes('.rspec') ? 'bundle exec rspec' : 'bundle exec rake test', 'Gemfile'));
  if (existsSync(join(dir, 'bin', 'rails'))) out.push(std('rails-server', win ? 'ruby bin/rails server' : 'bin/rails server', 'bin/rails', true));
  else if (names.includes('config.ru')) out.push(std('rackup', 'bundle exec rackup', 'config.ru', true));
  if (names.includes('artisan')) out.push(std('artisan-serve', 'php artisan serve', 'artisan', true), std('artisan-test', 'php artisan test', 'artisan'));
  else if (existsSync(join(dir, 'bin', 'console')) && existsSync(join(dir, 'public', 'index.php'))) out.push(std('php-serve', 'php -S localhost:8000 -t public', 'public/index.php', true));
  if (names.includes('mix.exs')) {
    const phoenix = /:phoenix\b/.test(readFileSync(join(dir, 'mix.exs'), 'utf8'));
    out.push(std('mix-test', 'mix test', 'mix.exs'), phoenix ? std('phx-server', 'mix phx.server', 'mix.exs', true) : std('mix-run', 'mix run --no-halt', 'mix.exs', true));
  }
  if (names.includes('Package.swift')) out.push(std('swift-build', 'swift build', 'Package.swift'), std('swift-test', 'swift test', 'Package.swift'));
  const py = names.includes('pyproject.toml') || names.includes('requirements.txt') || names.includes('setup.py');
  const pyText = names.includes('pyproject.toml') ? readFileSync(join(dir, 'pyproject.toml'), 'utf8') : '';
  if (py && (names.includes('pytest.ini') || /\[tool\.pytest/.test(pyText) || names.includes('tests') || names.includes('test'))) {
    const runner = existsSync(join(dir, 'uv.lock')) ? 'uv run pytest' : existsSync(join(dir, 'poetry.lock')) ? 'poetry run pytest' : win ? 'python -m pytest' : 'python3 -m pytest';
    out.push(std('pytest', runner, names.includes('pytest.ini') ? 'pytest.ini' : 'pyproject.toml or tests/'));
  }
  if (!names.includes('manage.py')) { const start = pythonStart(dir, names, win); if (start) out.push(start); }
  if (py && /\[tool\.ruff/.test(pyText)) out.push(std('ruff-check', existsSync(join(dir, 'uv.lock')) ? 'uv run ruff check .' : 'ruff check .', 'pyproject.toml'));
  if (existsSync(join(dir, 'Cargo.toml'))) {
    out.push(std('cargo-run', 'cargo run', 'Cargo.toml', existsSync(join(dir, 'src', 'main.rs'))), std('cargo-build', 'cargo build', 'Cargo.toml'), std('cargo-test', 'cargo test', 'Cargo.toml'),
      std('cargo-check', 'cargo check', 'Cargo.toml'), std('cargo-fmt', 'cargo fmt', 'Cargo.toml'), std('cargo-clippy', 'cargo clippy', 'Cargo.toml'));
  }
  if (existsSync(join(dir, 'go.mod'))) {
    // Programs under cmd/ are each started by their folder; the first is what `start` runs when the module root is not one.
    const commands = isGoMainPackage(dir) ? [] : topLevel(join(dir, 'cmd')).filter((c) => isGoMainPackage(join(dir, 'cmd', c)));
    commands.forEach((c, i) => out.push(std(`go-run-${c}`, `go run ./cmd/${c}`, `cmd/${c}`, i === 0)));
    out.push(std('go-run', 'go run .', 'go.mod', isGoMainPackage(dir)), std('go-build', 'go build ./...', 'go.mod'), std('go-test', 'go test ./...', 'go.mod'), std('go-vet', 'go vet ./...', 'go.mod'));
  }
  const dotnet = dotnetApps(dir);
  if (dotnet.length) {
    const runnable = dotnetRunnable(dotnet);
    // One project of its own runs as it is; a solution runs each program by its project file.
    if (dotnet.length === 1 && !dotnet[0]!.file.includes('/')) out.push(std('dotnet-run', 'dotnet run', '.NET project', runnable.length === 1));
    else for (const app of runnable) out.push(std(`dotnet-run-${app.slug}`, `dotnet run --project ${quotePath(app.file)}`, app.file, app.kind === 'web'));
    out.push(std('dotnet-build', 'dotnet build', '.NET project'));
    if (dotnet.some((a) => a.kind === 'test') || dotnet.length === 1) out.push(std('dotnet-test', 'dotnet test', '.NET project'));
  }
  const db = isDatabaseFolder(dir) ? databaseService(dir) : null;
  if (db) {
    // Run where the compose file is, as its own project does: its .env and override file then apply as they do there.
    const at = dirname(db.file);
    const file = /^(docker-)?compose\.ya?ml$/i.test(basename(db.file)) ? '' : `-f ${quotePath(basename(db.file))} `;
    const from = relative(dir, db.file).split(/[\\/]/).join('/');
    out.push({ ...std('db-up', `docker compose ${file}up ${db.service}`, from, true), cwd: at }, { ...std('db-down', `docker compose ${file}stop ${db.service}`, from), cwd: at });
  }
  if (existsSync(join(dir, 'manage.py'))) {
    out.push(std('django-runserver', 'python manage.py runserver', 'manage.py', true), std('django-test', 'python manage.py test', 'manage.py'), std('django-migrate', 'python manage.py migrate', 'manage.py'));
  }
  if (existsSync(join(dir, 'pubspec.yaml'))) {
    out.push(std('flutter-run', 'flutter run', 'pubspec.yaml', FLUTTER_PLATFORMS.some((d) => existsSync(join(dir, d)))), std('flutter-test', 'flutter test', 'pubspec.yaml'), std('flutter-analyze', 'flutter analyze', 'pubspec.yaml'));
  }
  const compose = COMPOSE_FILES.find((f) => existsSync(join(dir, f)));
  if (compose) out.push(std('compose-up', 'docker compose up', compose, true));
  return out;
}

/** Gradle's own way to start what the build makes: an application, a Spring Boot or Quarkus service, an Android app on a device. */
function gradleStarts(g: string, text: string, from: string, dir: string): ScriptDef[] {
  const std = (name: string, command: string, service: boolean): ScriptDef => ({ name, source: 'standard', command, cwd: dir, from, detail: command, service });
  if (/org\.springframework\.boot/.test(text)) return [std('gradle-boot-run', `${g} bootRun`, true)];
  if (/io\.quarkus/.test(text)) return [std('gradle-quarkus-dev', `${g} quarkusDev`, true)];
  if (/com\.android\.application/.test(text)) return [std('gradle-install-debug', `${g} installDebug`, false)];
  if (/\bapplication\b|mainClass/.test(text)) return [std('gradle-run', `${g} run`, true)];
  // A wrapper with no build file read here (a multi-project build) can still run; it is not a service on its own.
  return text ? [] : [std('gradle-run', `${g} run`, false)];
}

/** A Python web app or program by its entry file: FastAPI under uvicorn, Flask with flask run, otherwise the file. */
function pythonStart(dir: string, names: string[], win: boolean): ScriptDef | null {
  const entry = ['main.py', 'app.py', 'server.py', 'run.py'].find((f) => names.includes(f));
  if (!entry) return null;
  const text = readFileSync(join(dir, entry), 'utf8');
  const via = existsSync(join(dir, 'uv.lock')) ? 'uv run ' : existsSync(join(dir, 'poetry.lock')) ? 'poetry run ' : '';
  const python = via ? `${via}python` : win ? 'python' : 'python3';
  const module = entry.replace(/\.py$/, '');
  const app = /^(\w+)\s*=\s*(FastAPI|Flask|Starlette|Quart)\(/m.exec(text);
  const command = app?.[2] === 'Flask' || app?.[2] === 'Quart' ? `${via}flask --app ${module} run` : app ? `${via}uvicorn ${module}:${app[1]} --reload` : `${python} ${entry}`;
  return { name: 'python-run', source: 'standard', command, cwd: dir, from: entry, detail: command, service: Boolean(app) || /__name__\s*==\s*["']__main__["']/.test(text) };
}

const FLUTTER_PLATFORMS = ['android', 'ios', 'web', 'macos', 'windows', 'linux'];
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

/** A Go package named main in the folder itself: `go run .` builds a program, not a library. */
function isGoMainPackage(dir: string): boolean {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).some((f) => /^package\s+main\b/m.test(readFileSync(join(dir, f), 'utf8')));
  } catch {
    return false;
  }
}

/** A path for a command line: `/` works for dotnet and docker on every system; quoted when it has a space. */
function quotePath(p: string): string {
  const slashed = p.split(/[\\/]/).join('/');
  return /\s/.test(slashed) ? `"${slashed}"` : slashed;
}

function topLevel(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
