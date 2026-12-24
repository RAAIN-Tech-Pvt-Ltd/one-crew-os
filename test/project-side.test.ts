import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EntryView } from '../src/core/protocol.ts';
import { projectSide, services, servicesInside, testTasks } from '../src/ui/project-side.ts';

test('a project\'s addresses come from its links and what it printed, one for each port', () => {
  const found = services(['[up] Web http://localhost:5320'], ['listening on http://0.0.0.0:5330.', 'again http://localhost:5320/x', 'see https://example.com']);
  assert.deepEqual(found.map((s) => s.url), ['http://localhost:5320', 'http://localhost:5330']);
});

test('the services inside a folder, and its tests with how they last ended, are listed to run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-inside-'));
  for (const [folder, pkg] of [['services/api', '{"scripts":{"dev":"x"}}'], ['services/jobs', '{"scripts":{"start":"x"}}'], ['docs', '{"scripts":{"build":"x"}}'], ['node_modules/dep', '{"scripts":{"dev":"x"}}']]) {
    mkdirSync(join(dir, folder!), { recursive: true });
    writeFileSync(join(dir, folder!, 'package.json'), pkg!);
  }
  const inside = servicesInside(dir);
  assert.deepEqual(inside.map((i) => i.command).sort(), ['!npm --prefix services/api run dev', '!npm --prefix services/jobs run start']);
  assert.deepEqual(testTasks(['dev', 'test', 'lint', 'test:e2e', 'contest', 'build']), ['test', 'lint', 'test:e2e']);
  const entry = (name: string, exitCode: number) => ({ name, kind: 'job', state: 'exited', exitCode, tail: [] }) as unknown as EntryView;
  const rows = projectSide({ project: 'web', entries: [entry('web/test', 0), entry('web/lint', 2)], tasks: ['test', 'lint', 'typecheck'], links: [], up: new Map(), inside }, 40);
  const text = rows.map((r) => r.text).join('\n');
  assert.match(text, /Inside this project \(2\)[\s\S]*test\s+passed[\s\S]*lint\s+failed \(2\)[\s\S]*typecheck\s+not run/);
  assert.equal(rows.find((r) => r.text.includes('lint'))!.fill, 'task web lint');
});
