// The setup screens: each step shows its position, purpose and effect; product words are explained; question keys stay.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSetup } from '../src/core/setup.ts';
import { dataHome } from '../src/core/paths.ts';
import { wrapLine } from '../src/ui/screen-text.ts';
import { preferred } from '../src/core/routing/policy.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { readPlan } from '../src/core/storage/plan.ts';
import { addEmployee } from '../src/core/company/people.ts';
import { timeCommand } from '../src/core/company/time-cli.ts';

/** A repository folder with a parent of its own: setup looks at, and may create, folders beside the repository. */
const ownFolder = (): string => { const root = join(mkdtempSync(join(tmpdir(), 'onecrew-screens-')), 'repo'); mkdirSync(root); return root; };

async function screens(): Promise<{ lines: string[]; keys: string[] }> {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "0"' } }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const lines: string[] = [];
  const keys: string[] = [];
  try {
    await runSetup({ say: (t) => lines.push(...t.split('\n')), ask: async (_q, key) => { keys.push(key); return ''; }, ollama: async () => null }, { cwd: root, yes: true, preset: { standards: 'standard' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  return { lines, keys };
}

const TITLES = ['Your computer', 'Your project folder', 'Extra folders', 'Your projects', 'Start automatically', 'Testing and the live screen', 'Your AI assistants', 'Rules for your AI assistant', 'Shared to-do list', 'Company OS', 'Check and save'];

test('every step shows its position, its title and a purpose, in order', async () => {
  const { lines } = await screens();
  const heads = lines.flatMap((l, i) => { const m = /^Step (\d+) of (\d+): (.+)$/.exec(l); return m ? [{ n: Number(m[1]), total: Number(m[2]), title: m[3]!, purpose: lines[i + 1] ?? '' }] : []; });
  assert.deepEqual(heads.map((h) => h.title), TITLES);
  assert.deepEqual(heads.map((h) => h.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.ok(heads.every((h) => h.total === 11), 'the total is always shown');
  for (const h of heads) assert.ok(h.purpose.trim().length > 20 && !/^Step \d/.test(h.purpose), `step ${h.n} has a purpose line: ${JSON.stringify(h.purpose)}`);
});

test('the opening is short, and the screens use no product jargon', async () => {
  const { lines } = await screens();
  const opening = lines.slice(0, lines.findIndex((l) => /^Step 1 of/.test(l))).join('\n');
  assert.match(opening, /Nothing is written until the last step/);
  assert.match(opening, /Enter\s+accepts the suggested answer/);
  const asked = lines.slice(0, lines.findIndex((l) => /^Step 11 of/.test(l))).join('\n');
  assert.match(asked, /Local models, with no account and no key, come from Ollama if you want them: https:\/\/ollama\.com\/download/);
  assert.doesNotMatch(asked, /companion|handoff|standards kit|dev-run|runnable|continuity/i);
});

test('a terminal wraps long lines under their own column', () => {
  assert.deepEqual(wrapLine('    2) Standard   rules and documents and records and skills and hooks', 40), ['    2) Standard   rules and documents', '                  and records and skills', '                  and hooks']);
});

test('the step purposes are short sentences', async () => {
  const { lines } = await screens();
  const purposes = lines.flatMap((l, i) => (/^Step \d+ of \d+:/.test(l) ? [lines[i + 1] ?? ''] : []));
  const sentences = purposes.join(' ').split(/(?<=[.!?:])\s+/).filter(Boolean);
  const words = sentences.map((s) => s.split(/\s+/).length);
  const mean = words.reduce((a, b) => a + b, 0) / words.length;
  assert.ok(mean <= 22, `the average sentence is ${mean.toFixed(1)} words; plain wording keeps it under 23`);
});

test('the review lists every choice before anything is saved, and the question keys are unchanged', async () => {
  const { lines, keys } = await screens();
  const review = lines.findIndex((l) => /^Step 11 of 11/.test(l));
  const body = lines.slice(review, review + 16).join('\n');
  for (const label of ['project folder', 'settings saved', '`start` runs', 'starts itself', 'test command', 'live screen', 'AI assistant', 'AI rules']) assert.match(body, new RegExp(`\\n\\s+(\\[\\d\\]\\s+)?${label}\\s`), `the review lists ${label}`);
  for (const key of ['root', 'check', 'agent-provider', 'confirm']) assert.ok(keys.includes(key), `question key ${key} is still asked`);
  assert.equal(keys.at(-1) === 'confirm' || keys.includes('confirm'), true);
});

test('a running Ollama server is said, never asked: no account and no key are requested for it', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "0"' } }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const lines: string[] = [];
  const keys: string[] = [];
  try {
    await runSetup(
      {
        say: (t) => lines.push(...t.split('\n')),
        ask: async (_q, key) => { keys.push(key); return ''; },
        ollama: async () => ({ host: 'http://127.0.0.1:11434', models: [{ name: 'llama3:8b', parameterSize: '8B' }] }),
      },
      { cwd: root, yes: true, preset: { standards: 'standard' } },
    );
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const text = lines.join('\n');
  assert.match(text, /Local models: an Ollama server is running on http:\/\/127\.0\.0\.1:11434 with 1 model/);
  assert.match(text, /It needs no sign-in and no key/);
  assert.ok(!keys.some((k) => /ollama/i.test(k)), 'Ollama is never a question: no account and no key are requested');
});

test('setup installs and signs in every chosen agent, and says honestly where each stands', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const installed: string[] = [];
  const signedIn: string[][] = [];
  const script: Record<string, string[]> = { 'agent-provider': ['1,3'], 'agent:claude': ['1'], 'signin:claude': ['y'], 'agent:codex': ['1'], 'signin:codex': ['y'], confirm: ['n'] };
  const said: string[] = [];
  try {
    await runSetup({
      say: (t) => said.push(t),
      ask: async (_q, key) => script[key]?.shift() ?? '',
      ensure: async (tool) => { installed.push(tool.name); return join(root, `stand-in-${tool.command}`); },
      // Signing in is what makes the sign-in found afterwards; the screen's exit code alone proves nothing.
      spawnInteractive: async (cmd, args) => { signedIn.push([cmd, ...args]); return 0; },
      signedIn: (id) => signedIn.some((s) => s[0]!.includes(id)),
    }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const text = said.join('\n');
  assert.ok(installed.length <= 2, 'only the missing agents are installed, and never more than the chosen two');
  assert.match(text, /Where each assistant stands:/);
  assert.match(text, /Claude Code\s+signed in - ready to work/);
  assert.match(text, /OpenAI Codex \(ChatGPT\)\s+signed in - ready to work/);
  assert.match(text, /Ready to work: onecrew next/);
  assert.equal(signedIn.length, 2, 'each chosen agent got its own sign-in screen');
  assert.ok(signedIn.some((s) => s[0]!.includes('codex') && s[1] === 'login'), 'Codex signs in through its login subcommand');

  // A skipped sign-in is never reported as signed in.
  const second: Record<string, string[]> = { 'agent-provider': ['1'], 'agent:claude': ['1'], 'signin:claude': ['n'], confirm: ['n'] };
  const said2: string[] = [];
  try {
    await runSetup({
      say: (t) => said2.push(t),
      ask: async (_q, key) => second[key]?.shift() ?? '',
      ensure: async (tool) => join(root, `stand-in-${tool.command}`),
      spawnInteractive: async () => 1,
      signedIn: () => false,
    }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  assert.match(said2.join('\n'), /sign-in skipped; run: onecrew account login claude/);
  assert.doesNotMatch(said2.join('\n'), /Ready to work: onecrew next/, 'a skipped sign-in is not ready to work');
});

test('the companion step recommends the repository split, and a folder this account cannot read is said so', { skip: (process.platform === 'win32' && 'chmod 000 is not honoured on Windows') || (process.getuid?.() === 0 && 'root reads a chmod 000 folder') }, async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const business = join(root, 'company-business');
  mkdirSync(business);
  chmodSync(business, 0o000);
  const script: Record<string, string[]> = { 'companion:business:path': [business], confirm: ['y'] };
  const said: string[] = [];
  try {
    await runSetup({
      say: (t) => said.push(t),
      ask: async (_q, key) => script[key]?.shift() ?? '',
      ensure: async () => null,
      spawnInteractive: async () => 0,
    }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; chmodSync(business, 0o700); }
  const text = said.join('\n');
  assert.match(text, /Best as its own repository, separate from the code/);
  const notices = text.match(/is not readable from this account\. It is recorded as the owner configured it/g) ?? [];
  assert.ok(notices.length >= 2, `the step and the saved record both state it (found ${notices.length})`);
});

test('a models preset chosen in setup is saved and is what the router uses', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  const home = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  process.env.ONECREW_HOME = home;
  try {
    const answers: Record<string, string> = { 'agent-provider': '1', 'models-claude': '1' };
    await runSetup({ say: () => undefined, ask: async (_q, key) => answers[key] ?? '' }, { cwd: root, yes: true, preset: { standards: 'skip' } });
    assert.deepEqual(preferred('plan', join(dataHome(), 'agentops'), root), { routes: [{ provider: 'claude', model: 'heavy', effort: 'high' }], source: 'yours', key: 'plan' });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('setup asks which free models may take over only where OpenCode is there, and saves the answer', async () => {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  try {
    const go = async (here: boolean, free: string): Promise<string[]> => {
      const root = ownFolder();
      execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
      const asked: string[] = [], answers: Record<string, string> = { 'agent-provider': '1', 'free-models': free };
      await runSetup({ say: () => undefined, ask: async (_q, key) => { asked.push(key); return answers[key] ?? ''; }, openCode: async () => here }, { cwd: root, yes: true, preset: { standards: 'skip' } });
      return asked;
    };
    assert.ok(!(await go(false, '2')).includes('free-models'));
    assert.equal(new AgentOpsStore().settings().freeModels, undefined, 'nothing was asked, so nothing is saved');
    assert.ok((await go(true, '')).includes('free-models'));
    assert.equal(new AgentOpsStore().settings().freeModels?.filter, 'eu-us', 'the careful answer is the one Enter gives');
    await go(true, '2');
    assert.equal(new AgentOpsStore().settings().freeModels?.filter, 'all');
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('setup asks who uses the installation, saves the storage plan only when someone picks, and keeps a saved one', async () => {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  try {
    const go = async (answers: Record<string, string>, again?: string): Promise<{ root: string; said: string; asked: string[] }> => {
      const root = again ?? ownFolder();
      if (!again) execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
      const lines: string[] = [];
      const asked: string[] = [];
      await runSetup({ say: (t) => lines.push(t), ask: async (_q, key) => { asked.push(key); return answers[key] ?? ''; } }, { cwd: root, yes: true, preset: { standards: 'skip' } });
      return { root, said: lines.join('\n'), asked };
    };
    const later = await go({});
    assert.equal(readPlan(later.root), undefined, 'deciding later writes nothing');
    assert.match(later.said, /\[10\] company records decide later/);
    const team = await go({ 'storage-plan': '3' });
    assert.equal(readPlan(team.root)?.mode, 'team');
    assert.match(team.said, /Storage plan saved for a team/);
    // A later setup run shows the saved plan, does not ask again, and leaves it as it was.
    const saved = readPlan(team.root);
    const rerun = await go({ 'storage-plan': '2' }, team.root);
    assert.match(rerun.said, /Company records: kept by the plan for a team/);
    assert.ok(!rerun.asked.includes('storage-plan'), 'a saved plan is not asked again');
    assert.deepEqual(readPlan(team.root), saved);
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('records kept before any plan go with the plan setup saves, and a move that cannot be made saves no plan', async () => {
  const previous = process.env.ONECREW_HOME; const url = process.env.ONECREW_RECORDS_URL;
  const home = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  process.env.ONECREW_HOME = home; delete process.env.ONECREW_RECORDS_URL;
  try {
    const root = ownFolder();
    execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
    addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Engineer', authority: 'employee' });
    assert.equal(timeCommand('clockin', ['--as', 'lee'], root, { now: new Date('2026-12-15T03:00:00Z'), tz: 'UTC', home, env: {} }).code, 0);
    const lines: string[] = [];
    await runSetup({ say: (t) => lines.push(t), ask: async (_q, key) => (key === 'storage-plan' ? '3' : '') }, { cwd: root, yes: true, preset: { standards: 'skip' } });
    assert.match(lines.join('\n'), /Storage plan not saved: refused: the storage plan keeps attendance in PostgreSQL, but ONECREW_RECORDS_URL is not set/);
    assert.equal(readPlan(root), undefined, 'the hours stay readable where they are');
  } finally {
    if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous;
    if (url !== undefined) process.env.ONECREW_RECORDS_URL = url;
  }
});

test('back returns to the previous question, and a step number at the review changes only that step', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const asked: string[] = [];
  const said: string[] = [];
  const script: Record<string, string[]> = { 'agent:claude': ['back', '1'], 'agent-provider': ['1', '3'], 'agent:codex': ['1'], 'signin:codex': ['n'], confirm: ['6', 'n'], check: ['npm test', 'npm run verify'] };
  try {
    await runSetup({ say: (t) => said.push(t), ask: async (_q, key) => { asked.push(key); return script[key]?.shift() ?? ''; } }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  assert.deepEqual(asked.slice(asked.indexOf('agent-provider'), asked.indexOf('agent-provider') + 4), ['agent-provider', 'agent:claude', 'agent-provider', 'agent:codex']);
  const after = asked.slice(asked.indexOf('confirm') + 1);
  assert.deepEqual(after, ['check', 'dash', 'confirm'], 'only step 6 is asked again');
  assert.match(said.join('\n'), /test command\s+npm run verify[\s\S]*Nothing was saved/);
  assert.match(said.join('\n'), /AI assistant\s+OpenAI Codex/);
});

test('the folder itself is not listed as a project, and its test commands can be picked by number', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { dev: 'node -e 0', test: 'node -e 0' } }));
  mkdirSync(join(root, 'web'));
  writeFileSync(join(root, 'web', 'package.json'), JSON.stringify({ name: 'web', scripts: { dev: 'node -e 0' } }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const said: string[] = [];
  const questions: string[] = [];
  try {
    await runSetup({ say: (t) => said.push(t), ask: async (q, key) => { questions.push(q); return key === 'check' ? '1' : key === 'confirm' ? 'n' : ''; } }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const lists = questions.filter((q) => /Which (ones|should start)/.test(q));
  assert.equal(lists.length, 2);
  for (const list of lists) assert.match(list, /1\) web\n/);
  assert.doesNotMatch(lists.join(''), /\brepo\b/);
  assert.match(said.join('\n'), /test command\s+npm (run )?test/);
});

// Prompts whose answer changes what onecrew does must say so before the question, not after it is answered.
const EFFECT_PROMPTS = ['layout', 'work-github', 'signatures', 'steps', 'slow-checks', 'agent-pointers'];

async function transcript(): Promise<Map<string, string>> {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-effects-'));
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "0"', lint: 'node -e "0"' } }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-effects-home-'));
  const shown = new Map<string, string>();
  let since: string[] = [];
  try {
    await runSetup({
      say: (t) => since.push(...t.split('\n')),
      ask: async (_q, key) => { if (!shown.has(key)) shown.set(key, since.join('\n')); since = []; return ''; },
      ollama: async () => null,
    }, { cwd: root, yes: true, preset: { standards: 'standard' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  return shown;
}

test('each prompt that changes behavior says what each answer does before it asks', async () => {
  const shown = await transcript();
  for (const key of EFFECT_PROMPTS) {
    const text = shown.get(key);
    assert.ok(text !== undefined, `the prompt "${key}" was never asked in this run`);
    if (key === 'layout') assert.match(text, /1\) Next to [^\n]* - .{20,}\n\s*2\) Inside [^\n]* - .{20,}/, 'both layout options say what they do');
    else assert.match(text, /\n\s*Yes: .{10,}\n\s*No: .{10,}/, `"${key}" shows what Yes and what No does`);
  }
});

test('setup offers visibility for the website and scaffolds only the missing pieces', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const web = mkdtempSync(join(tmpdir(), 'onecrew-web-'));
  mkdirSync(join(web, 'public')); mkdirSync(join(web, 'dist'));
  writeFileSync(join(web, 'public', 'robots.txt'), 'User-agent: *\nAllow: /\n');
  writeFileSync(join(web, 'dist', 'index.html'), '<html><head><title>Widget</title></head></html>');
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const said: string[] = [];
  const answers: Record<string, string> = { 'companion:website:where': web, 'site-visibility': 'y', 'site-origin': 'https://example.test', 'site-company': 'Acme', 'site-product': 'Widget', 'site-summary': 'a widget for small teams' };
  try {
    await runSetup({ say: (t) => said.push(t), ask: async (_q, key) => answers[key] ?? '' }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const text = said.join('\n');
  assert.match(text, /Website folder: .*onecrew-web-/, 'the folder is named');
  assert.match(text, /It already has: robots\.txt\. Nothing there is replaced/);
  assert.match(text, /Not there yet: llms\.txt, sitemap\.xml, structured data/);
  assert.equal(readFileSync(join(web, 'public', 'robots.txt'), 'utf8'), 'User-agent: *\nAllow: /\n', 'the existing robots.txt is kept as it was');
  assert.match(text, /kept robots\.txt/);
  for (const f of ['llms.txt', 'entity.json', 'visibility-head.html', 'onecrew-attribution.js', 'sitemap.xml']) assert.ok(existsSync(join(web, 'public', f)), `${f} written`);
  assert.equal(JSON.parse(readFileSync(join(web, 'public', 'entity.json'), 'utf8')).training, 'disallow', 'training is not allowed unless the person says yes');
  assert.match(readFileSync(join(web, 'public', 'sitemap.xml'), 'utf8'), /<loc>https:\/\/example\.test\/<\/loc>/);
});

test('setup offers to map the GitHub project board onto statuses the project has, and writes only on a yes (#268)', async () => {
  const run = async (answers: Record<string, string>) => {
    const root = ownFolder();
    execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git']);
    const previous = process.env.ONECREW_HOME;
    process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
    const said: string[] = [];
    const calls: string[] = [];
    const gh = (args: string[]) => {
      calls.push(args.join(' '));
      if (args.slice(0, 2).join(' ') === 'project field-list') return JSON.stringify({ fields: [{ name: 'Status', options: ['Todo', 'In Progress', 'PR Review', 'Done'].map((name) => ({ name })) }] });
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    };
    try {
      await runSetup({ say: (t) => said.push(t), ask: async (_q, key) => answers[key] ?? '', gh }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
    } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
    return { text: said.join('\n'), file: join(root, '.onecrew', 'board.json'), calls };
  };

  const skipped = await run({});
  assert.match(skipped.text, /move your GitHub project board[\s\S]*never creates or renames a status/);
  assert.equal(existsSync(skipped.file), false, 'Enter skips the board');
  assert.equal(skipped.calls.length, 0, 'skipping reads nothing from GitHub');

  const declined = await run({ 'board-project': 'acme/7' });
  assert.match(declined.text, /in progress +In Progress\n[\s\S]*ready for QA +none/);
  assert.match(declined.text, /add the status to the project on GitHub/);
  assert.equal(existsSync(declined.file), false, 'without a yes nothing is written');

  const saved = await run({ 'board-project': 'acme/7', 'board-save': 'y' });
  const mapping = JSON.parse(readFileSync(saved.file, 'utf8'));
  assert.deepEqual(mapping.project, { owner: 'acme', number: 7 });
  assert.deepEqual(mapping.statuses, [{ role: 'inProgress', name: 'In Progress' }, { role: 'prReview', name: 'PR Review' }]);
  assert.match(saved.text, /Saved \.onecrew[\\/]board\.json[\s\S]*onecrew board doctor +check the board can be moved/);
  assert.ok(saved.calls.every((c) => c.startsWith('project field-list')), 'setup only reads the project');

  const template = await run({ 'board-project': 'solo' });
  assert.match(template.text, /a new project ".+" for acme, with:[\s\S]*statuses: Next, Doing, Done/);
  assert.equal(template.calls.length, 0, 'a template is shown, and made only on a yes');

  const wrong = await run({ 'board-project': 'acme' });
  assert.match(wrong.text, /--project takes <owner>\/<number>[\s\S]*Nothing was saved/);
});

test('setup reads at about a grade 8 level: the whole flow, and no long sentence far above it (#19)', async () => {
  const { grade, sentences, readableWords } = await import('../src/core/readability.ts');
  assert.ok(grade('The cat sat on the mat. It was warm.') < 3, 'a plain text grades low');
  assert.ok(grade('Configuration of heterogeneous organizational infrastructure necessitates comprehensive documentation.') > 14, 'a dense text grades high');
  assert.deepEqual(readableWords('Type `npm run dev` or <project> at ./web, then press Enter'), ['Type', 'or', 'at', 'then', 'press', 'Enter']);
  const root = mkdtempSync(join(tmpdir(), 'onecrew-reading-'));
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "0"' } }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-reading-home-'));
  const lines: string[] = [];
  try {
    // Every question is asked and answered with Enter, so the questions are read too, not only the screens.
    await runSetup({ say: (t) => lines.push(...t.split('\n')), ask: async (q) => { lines.push(q); return ''; }, ollama: async () => null }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'standard' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const text = lines.slice(0, lines.findIndex((l) => /^Step 11 of/.test(l))).join('\n');
  assert.ok(grade(text) <= 8, `setup reads at grade ${grade(text).toFixed(1)}; keep it at 8 or below`);
  const hard = sentences(text).filter((s) => readableWords(s).length >= 6 && grade(s) > 12);
  assert.deepEqual(hard, [], 'reword these long sentences in plainer words');
});

/** One repository with two projects, and setup run on it with these answers; its data folder is a new one. */
async function shortRun(answers: Record<string, string>): Promise<{ root: string; asked: string[]; said: string; finished: unknown[]; config: Record<string, unknown> | null; beside: string[] }> {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-short-'));
  const root = join(base, 'shop');
  for (const [name, script] of [['web', 'dev'], ['api', 'start']] as const) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'package.json'), JSON.stringify({ name, scripts: { [script]: 'node .', test: 'node --test' } }));
  }
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-short-home-'));
  const asked: string[] = [];
  const said: string[] = [];
  const finished: unknown[] = [];
  try {
    const r = await runSetup({
      say: (t) => said.push(t), ask: async (_q, key) => { asked.push(key); return answers[key] ?? ''; }, ollama: async () => null, signedIn: () => false,
      detect: async () => [{ id: 'claude', name: 'Claude Code', command: 'claude', path: '/stand-in/claude', version: '1', keysSet: [], instructions: 'CLAUDE.md' }],
      finish: (_root, o) => { finished.push(o); },
    }, { cwd: root, yes: false });
    return { root, asked, said: said.join('\n'), finished, config: r ? r.config as unknown as Record<string, unknown> : null, beside: readdirSync(base) };
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
}

test('one repository is asked four questions at most, and gets no business, visuals, website or company file', async () => {
  const r = await shortRun({});
  assert.deepEqual(r.asked, ['scope', 'agent', 'rules', 'confirm']);
  assert.match(r.said, /Step 1 of 3[\s\S]*Step 2 of 3[\s\S]*Step 3 of 3/);
  assert.deepEqual(r.beside, ['shop'], 'no folder is made beside the repository');
  for (const name of ['business', 'visuals', 'website', 'company', join('.onecrew', 'company'), join('.onecrew', 'roles.json')]) assert.equal(existsSync(join(r.root, name)), false, name);
  assert.deepEqual(r.config!.companions, { business: null, visuals: null, website: null });
  assert.deepEqual(r.finished, [{ start: 'api', check: true }], 'it ends with a project running and a first check');
  assert.match(r.said, /onecrew setup --all[\s\S]*onecrew company setup/, 'the rest is named for later');
});

test('a short setup can save without starting, leave the rules out, and be cancelled', async () => {
  const saved = await shortRun({ rules: '2', confirm: 's' });
  assert.equal(existsSync(join(saved.root, '.onecrew', 'standards.json')), false);
  assert.deepEqual(saved.finished, [{ check: false }]);
  const left = await shortRun({ confirm: 'n' });
  assert.equal(left.config, null);
  assert.deepEqual(readdirSync(left.root).sort(), ['.git', 'api', 'web']);
});

test('a website that already has visibility is checked, not set up again, and only what is missing is offered (kept on a repeat run)', async () => {
  const root = ownFolder();
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  const web = mkdtempSync(join(tmpdir(), 'onecrew-web-'));
  mkdirSync(join(web, 'public')); mkdirSync(join(web, 'dist'));
  for (const f of ['robots.txt', 'llms.txt', 'sitemap.xml']) writeFileSync(join(web, 'public', f), f === 'robots.txt' ? 'User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml\n' : 'x\n');
  writeFileSync(join(web, 'dist', 'index.html'), '<html><head><title>Shop</title><script type="application/ld+json">{"@type":"Organization"}</script></head></html>');
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-screens-home-'));
  const said: string[] = [];
  const asked: string[] = [];
  try {
    await runSetup({ say: (t) => said.push(t), ask: async (_q, key) => { asked.push(key); return key === 'companion:website:where' ? web : ''; } }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
  const text = said.join('\n');
  assert.match(text, /Website folder: .*onecrew-web-/);
  assert.match(text, /It already has: robots\.txt, llms\.txt, sitemap\.xml, structured data \(JSON-LD\)/);
  assert.ok(asked.includes('site-check'), 'checking is offered');
  assert.match(text, /(Nothing to improve in|thing\(s\) to improve in) .*dist/, 'it checked the built site at the address its own files name');
  assert.ok(!asked.includes('site-visibility'), 'nothing is missing, so setting it up is not offered');
  assert.ok(!asked.includes('site-origin'));
  assert.ok(!existsSync(join(web, 'public', 'entity.json')), 'nothing was written');
});
