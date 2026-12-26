// Every tracked environment template is named .env.example or .env.<purpose>.example, so a template is easy to find
// and .gitignore lets it through while the filled-in copy stays ignored.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..');
const TEMPLATE = /^\.env(\.[a-z0-9]+(-[a-z0-9]+)*)*\.example$/;
const SUFFIX = '(example|sample|template|dist|tmpl)';
const LOOKS_LIKE_ENV_TEMPLATE = new RegExp(`(^|[._-])env([._-].*)?\\.${SUFFIX}$|\\.${SUFFIX}([._-].*)?\\.env$`);

function misnamedTemplates(paths: string[]): string[] {
  return paths.filter((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return LOOKS_LIKE_ENV_TEMPLATE.test(name) && !TEMPLATE.test(name);
  });
}

test('environment templates follow .env.<purpose>.example', () => {
  const tracked = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.deepEqual(misnamedTemplates(tracked), []);
});

test('the check knows the old spellings from the good ones', () => {
  const bad = ['deploy/deploy.env.example', 'scripts/release/release.env.example', 'a.example.env', '.env.sample', '.env.local.template', 'env.dist', '.env-prod.example'];
  const good = ['deploy/.env.platform.test.example', '.env.example', '.env.deploy.example', 'closed/platform/.env.example', 'src/env.ts', 'test/env-template-names.test.ts'];
  assert.deepEqual(misnamedTemplates([...bad, ...good]), bad);
});
