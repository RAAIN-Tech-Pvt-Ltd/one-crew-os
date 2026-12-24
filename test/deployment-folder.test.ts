// A folder that only says how to run a server is not offered as a project to work on.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { discoverProjects } from '../src/core/workspace.ts';

test('a compose file alone does not make a deployment folder a project; its own scripts do', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-deploy-'));
  for (const name of ['deploy', 'shop', 'infra']) mkdirSync(join(root, name));
  writeFileSync(join(root, 'deploy', 'compose.yml'), 'services: {}\n');
  writeFileSync(join(root, 'shop', 'compose.yml'), 'services: {}\n');
  writeFileSync(join(root, 'infra', 'package.json'), JSON.stringify({ scripts: { start: 'node x.js' } }));
  assert.deepEqual(discoverProjects(root).map((p) => p.name).sort(), ['infra', 'shop']);
});
