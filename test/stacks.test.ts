// Every kind of project is found and started with its own commands: a .NET solution with several programs, a database
// made of SQL files, Flutter, Python, Gradle, Maven, Go, Rails and Phoenix; folders that only ship things are not projects.
// The two workspaces below are shaped like real product repositories: a .NET + Angular + Flutter ERP, and a Python
// backend with its database project beside it.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { Supervisor } from '../src/core/daemon/supervisor.ts';
import { workspacePaths } from '../src/core/paths.ts';
import { detectStart, howItStarts, newProject, projectsCommand, whatIsThere } from '../src/core/projects.ts';
import { discoverScripts, pickStartScript } from '../src/core/scripts.ts';
import { askProject } from '../src/core/setup.ts';
import { composeServices, databaseService, dotnetApps, isDatabaseFolder } from '../src/core/stacks.ts';
import { discoverProjects } from '../src/core/workspace.ts';

function make(files: Record<string, string>, git = true): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-stacks-'));
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-home-'));
  if (git) mkdirSync(join(root, '.git'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const WEB = '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>';
const EXE = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>';
const LIB = '<Project Sdk="Microsoft.NET.Sdk"></Project>';
const TESTS = '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" /></ItemGroup></Project>';
const POSTGRES = 'services:\n  postgres:\n    image: postgres:17\n  redis:\n    image: redis:7-alpine\n';

/** An ERP: a .NET solution of two web APIs, two migration programs, a library and tests; SQL; Angular; Flutter; infra. */
const erp = () => make({
  'src/erp-backend/Erp.sln': '',
  'src/erp-backend/erp/Api/Api.csproj': WEB,
  'src/erp-backend/erp/Migration/Migration.csproj': EXE,
  'src/erp-backend/identity/Api/Identity.Api.csproj': WEB,
  'src/erp-backend/identity/Migration/Identity.Migration.csproj': EXE,
  'src/erp-backend/building-blocks/Core/Core.csproj': LIB,
  'src/erp-backend/tests/Core.Tests/Core.Tests.csproj': TESTS,
  'src/erp-database/erp/core/tables/user.sql': 'create table x();',
  'src/erp-database/erp/core/procedures/save_user.sql': 'select 1;',
  'src/erp-database/erp/ams/voucher_workflow.json': '{}',
  'src/erp-web/package.json': JSON.stringify({ scripts: { start: 'ng serve', build: 'ng build' } }),
  'src/erp-mobile/pubspec.yaml': 'name: erp\n',
  'src/erp-mobile/lib/main.dart': '',
  'src/erp-mobile/android/app/build.gradle': '',
  'infra/compose.yml': 'name: erp\nservices:\n  postgres:\n    image: postgres:17\n  api:\n    build:\n      context: ..\n',
  'infra/compose.dev.yml': POSTGRES,
  'infra/mobile-android/compose.yml': 'services:\n  builder:\n    build: .\n',
  'infra/mobile-android/Dockerfile': 'FROM ubuntu',
  'infra/docker/api.Dockerfile': 'FROM dotnet',
});

/** A Python backend whose compose file runs the database, the database project beside it, and a self-hosted bundle. */
const guard = () => make({
  'src/guard-backend/pyproject.toml': '[project]\nname = "guard"\n',
  'src/guard-backend/compose.yaml': `${POSTGRES}  milvus:\n    image: milvusdb/milvus:v2\n`,
  'src/guard-backend/compose.prod.yaml': POSTGRES,
  'src/guard-database/README.md': '# The database',
  'src/guard-database/migrations/20260905000100_create_core.sql': 'create table a();',
  'src/guard-database/migrations/20260905000200_seed.sql': 'insert into a values ();',
  'src/guard-database/migrations/compatibility.json': '{}',
  'scripts/self-hosted/compose.yaml': POSTGRES,
  'scripts/self-hosted/install.sh': '#!/bin/sh\n',
});

const names = (root: string) => discoverProjects(root, {}).map((p) => p.name).sort();

test('an ERP-shaped repository lists its backend, database, web and mobile projects, and not its infra folders', () => {
  const root = erp();
  assert.deepEqual(names(root), ['erp-backend', 'erp-backend-erp-api', 'erp-backend-identity-api', 'erp-database', 'erp-mobile', 'erp-web']);
});

test('a .NET solution with two web APIs is a group: each API is a project started with dotnet run, the solution starts both', () => {
  const root = erp();
  const all = discoverProjects(root, {});
  const backend = all.find((p) => p.name === 'erp-backend')!;
  assert.deepEqual(backend.members, ['erp-backend-erp-api', 'erp-backend-identity-api']);
  assert.equal(backend.startScript, undefined, 'the solution itself runs no one program');
  const api = all.find((p) => p.name === 'erp-backend-erp-api')!;
  assert.equal(api.dir, join(root, 'src', 'erp-backend', 'erp', 'Api'));
  assert.equal(api.group, 'erp-backend');
  assert.equal(pickStartScript(discoverScripts(api.dir))?.command, 'dotnet run');
  assert.equal(howItStarts(backend), 'starts erp-backend-erp-api, erp-backend-identity-api');
});

test('a solution runs each program by its project file; migrations run on request, tests and libraries do not run', () => {
  const scripts = discoverScripts(join(erp(), 'src', 'erp-backend'), { plat: 'posix' }).filter((s) => s.source === 'standard');
  const by = Object.fromEntries(scripts.map((s) => [s.name, s]));
  assert.equal(by['dotnet-run-erp-api']?.command, 'dotnet run --project erp/Api/Api.csproj');
  assert.equal(by['dotnet-run-erp-api']?.service, true);
  assert.equal(by['dotnet-run-identity-migration']?.command, 'dotnet run --project identity/Migration/Identity.Migration.csproj');
  assert.equal(by['dotnet-run-identity-migration']?.service, false, 'a migration ends; it is not a server');
  assert.equal(scripts.some((s) => /core/.test(s.name) && s.name.startsWith('dotnet-run')), false, 'neither the library nor the tests run');
  assert.ok(by['dotnet-build'] && by['dotnet-test']);
});

test('a solution with one web app starts it directly, with no group', () => {
  const root = make({ 'api/Shop.sln': '', 'api/src/Shop.Api/Shop.Api.csproj': WEB, 'api/src/Shop.Domain/Shop.Domain.csproj': LIB });
  const api = discoverProjects(root, {}).find((p) => p.name === 'api')!;
  assert.equal(api.members, undefined);
  assert.equal(api.startScript, 'dotnet-run-src-shop-api');
  assert.equal(howItStarts(api), 'dotnet run --project src/Shop.Api/Shop.Api.csproj');
});

test('.NET projects are told apart by what they build', () => {
  const dir = make({ 'x.sln': '', 'a/A.csproj': WEB, 'b/B.csproj': EXE, 'c/C.csproj': LIB, 'd/D.Tests.csproj': LIB, 'e/E.fsproj': '<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>' }, false);
  assert.deepEqual(dotnetApps(dir).map((a) => [a.slug, a.kind]), [['a', 'web'], ['b', 'program'], ['c', 'library'], ['d', 'test'], ['e', 'web']]);
  assert.deepEqual(dotnetApps(make({ 'tools/a/A.csproj': EXE }, false)), [], 'no solution and no project file of its own: not read as one solution');
});

test('a database project of SQL files starts the database server from the local compose file, not the shipping one', () => {
  const root = erp();
  const db = join(root, 'src', 'erp-database');
  assert.equal(isDatabaseFolder(db), true);
  const up = discoverScripts(db).find((s) => s.name === 'db-up')!;
  assert.equal(up.command, 'docker compose -f compose.dev.yml up postgres');
  assert.equal(up.cwd, join(root, 'infra'), 'it runs where the compose file is, so its .env applies');
  assert.equal(up.service, true);
  assert.equal(discoverProjects(root, {}).find((p) => p.name === 'erp-database')?.startScript, 'db-up');
});

test('a migration chain beside a backend starts the backend compose file\'s database, not a self-hosted bundle\'s', () => {
  const root = guard();
  const db = join(root, 'src', 'guard-database');
  assert.equal(isDatabaseFolder(db), true);
  assert.deepEqual(databaseService(db), { file: join(root, 'src', 'guard-backend', 'compose.yaml'), service: 'postgres', image: 'postgres:17' });
  const up = discoverScripts(db).find((s) => s.name === 'db-up')!;
  assert.equal(up.command, 'docker compose up postgres', 'the default file name, so its override file applies too');
  assert.equal(up.cwd, join(root, 'src', 'guard-backend'));
  assert.ok(!names(root).includes('self-hosted'), 'a compose bundle nested under scripts/ ships the product; it is not a project');
  assert.ok(names(root).includes('guard-database'));
});

test('a database project with no server to start is still listed, and start says what to do', async () => {
  const root = make({ 'db/tables/a.sql': 'create table a();' });
  const db = discoverProjects(root, {}).find((p) => p.name === 'db')!;
  assert.ok(db, 'it is found');
  assert.equal(db.startScript, undefined);
  assert.match(howItStarts(db), /database \(SQL files\): no server found/);
  const sup = new Supervisor(root, workspacePaths(root), () => {});
  await assert.rejects(sup.start({ project: 'db', extra: [] }), /has no start script[\s\S]*database project \(SQL files\)/);
});

test('SQL inside an application is not a database project of its own', () => {
  assert.equal(isDatabaseFolder(make({ 'package.json': '{}', 'db/a.sql': '' }, false)), false);
  assert.equal(isDatabaseFolder(make({ 'a.py': '', 'b.py': '', 'c.py': '', 'one.sql': '' }, false)), false, 'mostly code, and not named like a database');
  assert.equal(isDatabaseFolder(make({ 'flyway.conf': '' }, false)), true, 'a migration tool\'s own config says so');
  assert.equal(isDatabaseFolder(make({ 'backend/pyproject.toml': '', 'database/a.sql': '' }, false)), false, 'a folder of projects is not one database');
});

test('compose services are read with their images', () => {
  assert.deepEqual(composeServices('name: x\nx-env: &e\n  A: 1\nservices:\n  db:\n    image: "postgres:17"\n  api:\n    build: .\n    environment: *e\nvolumes:\n  data:\n'),
    [{ name: 'db', image: 'postgres:17', build: false }, { name: 'api', image: '', build: true }]);
});

test('anything inside a deployment folder is not a project unless it has scripts of its own', () => {
  const root = make({
    'infra/mobile-android/compose.yml': 'services: {}\n',
    'k8s/base/compose.yml': 'services: {}\n',
    'deploy/tool/package.json': JSON.stringify({ scripts: { start: 'node a.js' } }),
  });
  assert.deepEqual(names(root), ['tool']);
});

test('each stack starts with its own command when it has no script for it', () => {
  const start = (files: Record<string, string>) => pickStartScript(discoverScripts(make(files, false), { plat: 'posix' }))?.command;
  assert.equal(start({ 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n', 'uv.lock': '' }), 'uv run uvicorn main:app --reload');
  assert.equal(start({ 'app.py': 'from flask import Flask\nserver = Flask(__name__)\n' }), 'flask --app app run');
  assert.equal(start({ 'main.py': 'if __name__ == "__main__":\n    run()\n' }), 'python3 main.py');
  assert.equal(start({ 'pom.xml': '<project><build><plugins><plugin>spring-boot-maven-plugin</plugin></plugins></build></project>' }), 'mvn spring-boot:run');
  assert.equal(start({ 'build.gradle.kts': 'plugins { id("org.springframework.boot") }\n', gradlew: '' }), './gradlew bootRun');
  assert.equal(start({ 'build.gradle': "plugins { id 'application' }\n" }), 'gradle run');
  assert.equal(start({ 'go.mod': 'module x\n', 'cmd/api/main.go': 'package main\n', 'cmd/worker/main.go': 'package main\n' }), 'go run ./cmd/api');
  assert.equal(start({ Gemfile: '', 'bin/rails': '' }), 'bin/rails server');
  assert.equal(start({ 'mix.exs': 'defp deps, do: [{:phoenix, "~> 1.7"}]' }), 'mix phx.server');
});

test('an Android app is installed on request, not started as a server; a Gradle library does not start', () => {
  const scripts = discoverScripts(make({ 'build.gradle.kts': 'plugins { id("com.android.application") }\n', gradlew: '' }, false), { plat: 'posix' });
  assert.equal(scripts.find((s) => s.name === 'gradle-install-debug')?.service, false);
  assert.equal(pickStartScript(scripts), null);
  assert.equal(pickStartScript(discoverScripts(make({ 'build.gradle': "plugins { id 'java-library' }\n", gradlew: '' }, false), { plat: 'posix' })), null);
});

test('projects add takes a folder alone and reads how it starts; with nothing to read it asks for the command', async () => {
  const root = make({ 'tools/api/package.json': JSON.stringify({ scripts: { dev: 'node a.js' } }), 'site/index.html': '' }, false);
  const added = newProject(['tools/api'], root, root, {});
  assert.deepEqual(added, { name: 'api', dir: join(root, 'tools', 'api'), kind: 'scripts' });
  assert.match(detectStart(added.dir) ?? '', /starts with npm run dev/);
  assert.throws(() => newProject(['site'], root, root, {}), /needs --command "<start command>": nothing in .* says how it starts/);
  const r = await projectsCommand(['add', 'tools/api'], root, root);
  assert.match(r.lines.join('\n'), /added api: starts with npm run dev/);
});

test('setup adds a missing project by its folder: what it is and how it starts are read, the command asked only when needed', async () => {
  const root = erp();
  const asked: string[] = [];
  const said: string[] = [];
  const answers = (map: Record<string, string>) => async (_q: string, key: string, fallback?: string) => { asked.push(key); return map[key] ?? fallback ?? ''; };
  // Already listed: said, and not added twice.
  assert.equal(await askProject(answers({ 'project:dir': 'src/erp-backend' }), (t) => said.push(t), root, root, []), null);
  assert.match(said.join('\n'), /src[\\/]erp-backend is already in the list as erp-backend \(starts erp-backend-erp-api, erp-backend-identity-api\)/);
  // A folder outside what is found: its start is read, so only the folder and the name are asked.
  mkdirSync(join(root, 'labs', 'deploy-free'), { recursive: true });
  writeFileSync(join(root, 'labs', 'deploy-free', 'main.py'), 'from fastapi import FastAPI\napp = FastAPI()\n');
  asked.length = 0;
  const found = await askProject(answers({ 'project:dir': 'labs/deploy-free' }), (t) => said.push(t), root, root, []);
  assert.deepEqual(asked, ['project:dir', 'project:name']);
  assert.equal(found?.name, 'deploy-free');
  assert.equal(found?.command, undefined, 'the start it read is used, not a typed one');
  // Nothing to read: the command is asked.
  mkdirSync(join(root, 'notes'));
  asked.length = 0;
  const typed = await askProject(answers({ 'project:dir': 'notes', 'project:command': 'npx serve .' }), (t) => said.push(t), root, root, []);
  assert.deepEqual(asked, ['project:dir', 'project:name', 'project:command']);
  assert.equal(typed?.command, 'npx serve .');
  assert.equal(await askProject(answers({ 'project:dir': 'missing' }), (t) => said.push(t), root, root, []), null);
  assert.match(said.at(-1) ?? '', /not added: there is no folder at/);
  assert.equal(whatIsThere(join(root, 'notes'), root, {}), null);
});

test('starting a solution starts each of its programs; stopping it stops them all', async () => {
  const root = erp();
  // A stand-in for dotnet that keeps running, so the test needs no .NET SDK.
  const bin = mkdtempSync(join(tmpdir(), 'crew-fake-dotnet-'));
  writeFileSync(join(bin, 'dotnet'), '#!/bin/sh\nexec node -e "setInterval(() => {}, 1000)"\n');
  chmodSync(join(bin, 'dotnet'), 0o755);
  writeFileSync(join(bin, 'dotnet.cmd'), '@node -e "setInterval(() => {}, 1000)"\r\n');
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
  const sup = new Supervisor(root, workspacePaths(root), () => {});
  try {
    await sup.start({ project: 'erp-backend', extra: [], env });
    const running = () => sup.status().then((s) => s.entries.filter((e) => e.state === 'running').map((e) => e.name).sort());
    assert.deepEqual(await running(), ['erp-backend-erp-api', 'erp-backend-identity-api']);
    await assert.rejects(sup.start({ project: 'erp-backend', extra: [], env }), /already running/);
    const stopped = await sup.stop(['erp-backend']);
    assert.deepEqual(stopped.map((s) => s.name).sort(), ['erp-backend-erp-api', 'erp-backend-identity-api']);
    assert.deepEqual(await running(), []);
  } finally {
    await sup.stop(['erp-backend-erp-api', 'erp-backend-identity-api']);
  }
});
