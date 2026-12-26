// The company's record of what coding agents did: off until it is turned on, and never what was said.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const base = mkdtempSync(join(tmpdir(), 'team-work-'));
process.env.ONECREW_HOME = join(base, 'home');

const { addEmployee } = await import('../src/core/company/people.ts');
const { companySettings, setCompanySetting } = await import('../src/core/company/settings.ts');
const { workspacePaths } = await import('../src/core/paths.ts');
const { runsCommand } = await import('../src/core/runs/cli.ts');
const { RunRecorder } = await import('../src/core/runs/record.ts');
const { RunStore } = await import('../src/core/runs/store.ts');
const { readWork, teamWork } = await import('../src/core/runs/team.ts');
const { runHook } = await import('../src/core/standards/hooks.ts');
const { onecrewHooks } = await import('../src/core/standards/install.ts');
const { loadOptions } = await import('../src/core/standards/options.ts');
const { writeJsonAtomic } = await import('../src/core/state.ts');
const { companyPagesApi } = await import('../src/web/company-pages.ts');

const git = (cwd: string, ...a: string[]): void => { execFileSync('git', a, { cwd, windowsHide: true, stdio: 'pipe' }); };
let n = 0;
function company(): { os: string; shop: string } {
  const at = join(base, String(++n)), os = join(at, 'acme-os'), shop = join(at, 'shop');
  mkdirSync(os, { recursive: true }); mkdirSync(join(shop, '.onecrew'), { recursive: true });
  git(shop, 'init', '-q'); git(shop, 'config', 'user.name', 'Dana D'); git(shop, 'config', 'user.email', 'dana@acme.test'); git(shop, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  writeFileSync(join(shop, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'shop', packs: ['core', 'continuity'] }));
  writeJsonAtomic(workspacePaths(shop).config, { companions: { business: os } });
  addEmployee(shop, { id: 'dana', githubId: 1, login: 'dana', email: 'dana@acme.test', department: 'eng', position: 'x', authority: 'company_owner' });
  return { os, shop };
}
const commit = (cwd: string): void => { git(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'work'); };
function run(root: string, ok: boolean): string {
  const store = new RunStore(root), r = store.create({ session: '1', provider: 'claude', account: 'a', model: 'opus', request: 'the secret plan' });
  const rec = new RunRecorder(store, r.id, () => undefined);
  commit(root);
  rec.test('npm test', ok);
  rec.end(ok);
  return r.id;
}

test('a finished run is one line in the company repository, once the company keeps the record', async () => {
  const { os, shop } = company(), kept = (): string => companySettings(shop).find((s) => s.key === 'agent-work')!.value;
  run(shop, true);
  assert.deepEqual([kept(), readWork(shop).lines.length, existsSync(join(os, '.onecrew', 'company', 'agent-work'))], ['off', 0, false]);
  setCompanySetting(shop, 'agent-work', 'kept', 'dana', () => { throw new Error('GitHub is not asked'); });
  assert.equal(kept(), 'kept');

  const id = run(shop, false), all = readWork(shop).lines;
  assert.equal(all.length, 2, 'what ended before it was turned on and is still on this computer is taken in too');
  const line = all.find((l) => l.id === id)!;
  assert.deepEqual([line.person, line.repo, line.outcome, line.checks, line.commits.length > 0], ['dana', 'acme/shop', 'failed', { passed: 0, failed: 1 }, true]);
  const month = join(os, '.onecrew', 'company', 'agent-work', new Date().toISOString().slice(0, 7));
  assert.deepEqual(readdirSync(month), ['dana.jsonl']);
  assert.doesNotMatch(readFileSync(join(month, 'dana.jsonl'), 'utf8'), /secret plan|npm test|acme\.test/, 'no words of a request, command or address');
  assert.ok(!existsSync(join(shop, '.onecrew', 'company')));

  const out: string[] = [], io = { out: (t: string) => out.push(t), store: new RunStore(shop) };
  assert.equal(await runsCommand(['share'], io), 0);
  assert.match(out.join('\n'), /Nothing new/);
  appendFileSync(join(month, 'dana.jsonl'), '{"id":\n');
  assert.equal(await runsCommand(['team', '--days', '7'], io), 0);
  assert.match(out.join('\n'), /2 agent runs in the last 7 days[\s\S]*dana[\s\S]*1 of 2 passed[\s\S]*1 lines could not be read/);
  assert.equal(await runsCommand(['team', '--days', 'x'], io), 2);
  const page = await companyPagesApi(shop).endpoints['team-work']!(new URLSearchParams('days=7')) as ReturnType<typeof teamWork>;
  assert.deepEqual([page.runs, page.people[0]!.name, page.people[0]!.passed, page.repositories[0]!.name], [2, 'dana', 1, 'acme/shop']);
});

test('a Claude Code session started outside OneCrew is recorded when it ends, and one OneCrew started is not counted twice', async () => {
  const { shop } = company(), transcript = join(base, `t${n}.jsonl`), ts = new Date().toISOString();
  const say = (id: string, input: number) => `${JSON.stringify({ type: 'assistant', timestamp: ts, sessionId: 's1', requestId: id, message: { id, model: 'claude-x', content: 'private words', usage: { input_tokens: input, output_tokens: 1 } } })}\n`;
  writeFileSync(transcript, say('a', 10));
  const end = (env: NodeJS.ProcessEnv = {}) => runHook('session-end', JSON.stringify({ session_id: 's1', transcript_path: transcript, cwd: shop }), env, shop);
  assert.equal((await end()).code, 0);
  assert.equal(readWork(shop).lines.length, 0, 'off: nothing is written');
  setCompanySetting(shop, 'agent-work', 'kept', 'dana', () => { throw new Error('GitHub is not asked'); });
  await end({ ONECREW_AGENT: 'claude' });
  assert.equal(readWork(shop).lines.length, 0);
  await end(); await end();
  appendFileSync(transcript, say('b', 5));
  await end();
  assert.deepEqual(readWork(shop).lines.map((l) => [l.id, l.via, l.models, l.tokens, l.person]), [['c-s1', 'claude-code', ['claude-x'], 17, 'dana']], 'a resumed session is still one');
  assert.ok(onecrewHooks(loadOptions(shop)!).SessionEnd, 'the hook is installed with the others');
});
