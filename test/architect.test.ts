// The architect finds a known import cycle, refuses to run without approval, and verifies after an approved step.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { apply, architectCommand, inspect, makePlan, readPlan, writePlan, type Shell } from '../src/core/architect.ts';

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-arch-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
  return dir;
}

const REPO = {
  'src/a.ts': "import { b } from './b.ts';\nexport const a = () => b();\n",
  'src/b.ts': "import { c } from './c';\nexport const b = () => c();\n",
  'src/c.ts': "import { a } from './a.js';\nexport const c = () => a();\n",
  'src/free.ts': "export const free = 1;\n",
  'src/ui/view.ts': "import { db } from '../core/db.ts';\nexport const v = db;\n",
  'src/core/db.ts': "import { v } from '../ui/view.ts';\nexport const db = v;\n",
  '.onecrew/architecture.json': JSON.stringify({ layers: [{ name: 'ui', paths: ['src/ui/'], mayImport: ['core'] }, { name: 'core', paths: ['src/core/'], mayImport: [] }] }),
};

test('a known cycle is reported with the exact files and lines, and a layer violation is named', () => {
  const dir = fixture(REPO);
  try {
    const f = inspect(dir);
    const abc = f.cycles.find((c) => c.files.includes('src/a.ts'));
    assert.deepEqual(abc?.files, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
    assert.deepEqual(abc?.edges.map((e) => `${e.from}:${e.line}>${e.to}`).sort(), ['src/a.ts:1>src/b.ts', 'src/b.ts:1>src/c.ts', 'src/c.ts:1>src/a.ts']);
    assert.ok(f.cycles.some((c) => c.files.includes('src/core/db.ts') && c.files.includes('src/ui/view.ts')), 'the second cycle is found too');
    assert.deepEqual(f.violations.map((v) => `${v.from}:${v.line} ${v.rule}`), ['src/core/db.ts:1 core may not import ui']);
    assert.ok(f.unreferenced.includes('src/free.ts'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('apply refuses to run anything without the plan hash as approval', () => {
  const dir = fixture(REPO);
  try {
    const ran: string[] = [];
    const shell: Shell = (command) => { ran.push(command); return 0; };
    const out: string[] = [];
    architectCommand(['plan', '--verify', 'echo verify', '--run', 'echo edit'], dir, (t) => out.push(t));
    const plan = readPlan(dir);
    assert.ok(plan.steps.length >= 3);
    assert.equal(apply(dir, undefined, shell, (t) => out.push(t)), 2);
    assert.equal(apply(dir, 'deadbeefdeadbeef', shell, (t) => out.push(t)), 2, 'a different hash is not approval');
    assert.deepEqual(ran, [], 'nothing ran without approval');
    // editing the plan after approval is refused
    writeFileSync(join(dir, '.onecrew', 'architect-plan.json'), readFileSync(join(dir, '.onecrew', 'architect-plan.json'), 'utf8').replace('echo edit', 'rm -rf /'));
    assert.throws(() => apply(dir, plan.hash, shell, () => undefined), /edited after it was made/);
    assert.deepEqual(ran, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an approved one-step plan runs its edit, then its verification, and stops on a failure', () => {
  const dir = fixture({ 'src/a.ts': "import './b.ts';\n", 'src/b.ts': "import './a.ts';\n" });
  try {
    const plan = makePlan(inspect(dir), 'node verify.js', 'node edit.js');
    assert.equal(plan.steps.length, 1);
    writePlan(dir, plan);
    const ran: [string, string | undefined][] = [];
    const shell: Shell = (command, _cwd, env) => { ran.push([command, env.ONECREW_ARCHITECT_STEP]); return 0; };
    const out: string[] = [];
    assert.equal(apply(dir, plan.hash, shell, (t) => out.push(t)), 0);
    assert.deepEqual(ran.map((r) => r[0]), ['node edit.js', 'node verify.js'], 'the edit ran, then the verification');
    assert.match(ran[0]![1] ?? '', /Break the import cycle/);
    assert.ok(out.some((l) => /verified: node verify.js/.test(l)));
    const failing: Shell = (command) => (command === 'node verify.js' ? 1 : 0);
    assert.equal(apply(dir, plan.hash, failing, () => undefined), 1, 'a failed verification stops the run');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the real command writes a plan and a refused apply leaves the repository untouched', () => {
  const dir = fixture({ ...REPO, 'marker.txt': 'before' });
  try {
    const out: string[] = [];
    assert.equal(architectCommand(['plan', '--run', 'node -e "require(\'fs\').writeFileSync(\'marker.txt\',\'after\')"', '--verify', 'node -e "0"'], dir, (t) => out.push(t)), 0);
    assert.equal(architectCommand(['apply'], dir, (t) => out.push(t)), 2);
    assert.equal(readFileSync(join(dir, 'marker.txt'), 'utf8'), 'before');
    assert.ok(existsSync(join(dir, '.onecrew', 'architect-plan.json')));
    const hash = /Hash: (\w+)/.exec(out.join('\n'))![1]!;
    assert.equal(architectCommand(['apply', '--approve', hash], dir, (t) => out.push(t)), 0);
    assert.equal(readFileSync(join(dir, 'marker.txt'), 'utf8'), 'after', 'the approved step really ran');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('type-only imports are erased at run time, so they close no cycle; a value import still does', () => {
  const dir = fixture({
    'src/x.ts': "import { y } from './y.ts';\nexport interface X { n: number }\nexport const x = () => y;\n",
    'src/y.ts': "import type { X } from './x.ts';\nexport const y: X = { n: 1 };\n",
    'src/m.ts': "import {\n  type N,\n} from './n.ts';\nimport { n } from './n.ts';\nexport type M = N;\nexport const m = n;\n",
    'src/n.ts': "import type {\n  M,\n} from './m.ts';\nexport type N = number;\nexport const n = 1;\nexport type Back = M;\n",
    'src/p.ts': "import { q } from './q.ts';\nexport const p = 1; export const pq = q;\n",
    'src/q.ts': "import type { Z } from './z.ts';\nexport const q = async () => (await import('./p.ts')).p;\nexport type Q = Z;\n",
    'src/z.ts': 'export type Z = 1;\n',
  });
  try {
    const f = inspect(dir);
    assert.deepEqual(f.cycles.map((c) => c.files), [['src/p.ts', 'src/q.ts']], 'x/y and m/n are type-only one way; p/q is a real (dynamic) cycle');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the product's own source has no import cycles", () => {
  const f = inspect(join(import.meta.dirname, '..'));
  assert.deepEqual(f.cycles.map((c) => c.files.join(' <-> ')), []);
});
