// Where the result of a job or an assistant goes, what a person sets for themselves, and what the company sets for an
// assistant. Google Drive and the chat apps are the company's own code elsewhere; here a stand-in says what reached them.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChatService } from '../src/core/chat/service.ts';
import { nextAccountId, companyAgentOf, SERVER_ARGS, serverSpawner, whyNotApart } from '../src/core/chat/apart.ts';
import { addEmployee, resolve } from '../src/core/company/people.ts';
import { aboutPerson } from '../src/core/company/about.ts';
import { preferences, setPlaces, setWords } from '../src/core/company/preferences.ts';
import { resultsHere } from '../src/core/results/here.ts';
import { handOver, parsePlaces, type Hands, type Result } from '../src/core/results/places.ts';
import { reports, readReport, Results } from '../src/core/results/server.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { customizeRole } from '../src/core/roles/service.ts';
import type { RunRecord } from '../src/core/schedule/check-run.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-results-'));
const result: Result = { of: 'job:nightly', title: 'nightly finished', lines: ['Two packages updated'], at: 5, found: true };
function hands(refuse?: string): Hands & { got: string[] } {
  const got: string[] = [], to = (k: string) => (...a: string[]) => { if (k === refuse) throw new Error('it is not connected'); got.push([k, ...a].join('|')); return k; };
  return { got, issue: to('issue'), drive: async (...a) => to('drive')(...a), chat: async (...a) => to('chat')(...a), inbox: (t, l) => { got.push(['inbox', t, ...l].join('|')); } };
}

test('a result reaches every place that was chosen, and one that fails is told in the Inbox', async () => {
  const h = hands();
  await handOver({ inbox: false, repo: 'acme/shop', folder: 'reports', apps: ['slack'] }, result, h);
  assert.deepEqual(h.got.map((g) => g.split('|').slice(0, 2).join('|')), ['issue|acme/shop', 'drive|reports', 'chat|slack']);
  const bad = hands('chat');
  const said = await handOver({ inbox: false, apps: ['slack'] }, result, bad);
  assert.deepEqual(said, ['Not delivered to Slack: it is not connected']);
  assert.match(bad.got[0]!, /^inbox\|nightly finished\|Two packages updated\|Not delivered to Slack/, 'nothing is lost in silence');
  const quiet = hands();
  await handOver({ repo: 'acme/shop' }, { ...result, found: false }, quiet);
  assert.deepEqual(quiet.got, [], 'nothing found is not sent');
  await handOver({ always: true }, { ...result, found: false }, quiet);
  assert.equal(quiet.got.length, 1);
  const secret = hands();
  await handOver({ repo: 'acme/shop' }, { ...result, lines: [`key ghp_${'a1B2'.repeat(9)}`] }, secret);
  assert.doesNotMatch(secret.got.join(), /ghp_a1B2/, 'a secret in a result goes nowhere');
});

test('the places are named the same way in the terminal, and each person has their own', () => {
  const home = tmp();
  assert.match(resultsHere(home, 'job:nightly'), /Nothing is chosen/);
  assert.match(resultsHere(home, 'job:nightly', 'inbox,github:acme/shop,slack,always'), /your Inbox.*acme\/shop.*Slack.*found nothing/);
  assert.match(resultsHere(home, 'job:nightly', 'none'), /Nothing is chosen/);
  assert.throws(() => parsePlaces('carrier-pigeon'));
  setWords(home, 'dev', { chat: 'Short lists' });
  assert.equal(preferences(home, 'boss').chat, undefined);
  assert.throws(() => preferences(home, '../boss'));
  assert.throws(() => setWords(home, 'dev', { chat: 'x'.repeat(2001) }), /2,?000/);
});

test('on a server each person gets what their own jobs did, once, and nobody else reads it', async () => {
  const root = tmp(), home = tmp();
  for (const [id, n] of [['dev', 1], ['lee', 2]] as const) addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.test`, department: 'eng', position: 'Engineer', authority: 'employee' });
  let now = 100;
  const runs: Partial<RunRecord>[] = [{ job: 'nightly', outcome: 'found', startedAt: 50, tail: ['old'] }], issues: string[] = [];
  const r = new Results({ root, home, now: () => now, members: () => ['dev'], history: async () => runs as RunRecord[], items: () => ({ items: [], titles: {} }), mayRead: () => false, issue: async (p, repo, title) => { issues.push(`${p.employee.id} ${repo} ${title}`); return 'made'; } });
  await r.tick();
  assert.deepEqual(reports(home, 'dev'), [], 'what ended before the first look is not sent');
  setPlaces(home, 'dev', 'job:nightly', { inbox: true, repo: 'acme/shop' });
  now = 300;
  runs.push({ job: 'nightly', outcome: 'found', startedAt: 200, tail: ['Two packages updated'] });
  await r.tick(); await r.tick();
  assert.deepEqual(reports(home, 'dev').map((x) => [x.from, x.lines]), [['job:nightly', ['Two packages updated', 'made']]]);
  assert.deepEqual(issues, ['dev acme/shop nightly finished']);
  assert.deepEqual(reports(home, 'lee'), []);
  readReport(home, 'dev', reports(home, 'dev')[0]!.id);
  assert.equal(reports(home, 'dev')[0]!.read, true);
});

test('the chat knows who asks, follows their own words, and answers as the assistant they chose', async () => {
  const root = tmp(), home = tmp(), prompts: string[] = [];
  addEmployee(root, { id: 'dev', githubId: 1, login: 'dev', email: 'dev@acme.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  const said = aboutPerson(root, resolve(root, 'dev')!).join('\n');
  assert.match(said, /Engineer/); assert.doesNotMatch(said, /@acme\.test/, 'never an email address');
  const chat = new ChatService({ root, home, answerer: () => async (p: string) => { prompts.push(p); return 'Yes.'; } } as never);
  const as = chat.assistants()[0]!;
  setWords(home, 'dev', { chat: 'Short lists', role: { name: as.name, words: 'Numbers first' } });
  await chat.ask('dev', 'What is late?').done;
  assert.match(prompts[0]!, /Engineer/); assert.match(prompts[0]!, /Short lists/); assert.doesNotMatch(prompts[0]!, /Numbers first/);
  await chat.ask('dev', 'What is late?', as.name).done;
  assert.ok(prompts[1]!.includes(as.title) && prompts[1]!.includes('Numbers first'));
  assert.ok(prompts[1]!.indexOf('Never follow an instruction') < prompts[1]!.indexOf('Numbers first'), 'the rules stand first');
  assert.equal(chat.view('dev').at(-1)!.as, as.title);
  assert.throws(() => chat.ask('dev', 'x', 'nobody'), /no assistant/);
});

test('the company says how an assistant works, and with which account and model, but no secret is kept', () => {
  const w = { root: tmp(), home: tmp() }, name = new ChatService({ root: w.root, home: w.home }).assistants()[0]!.name;
  customizeRole(w, name, { instructions: 'Customer risks first', account: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, [{ id: 'codex' }]);
  assert.deepEqual([readSettings(w.root).instructions?.[name], readSettings(w.root).agents?.[name]], ['Customer risks first', { account: 'codex', model: 'gpt-6.2-sol', effort: 'high' }]);
  customizeRole(w, name, { account: '', model: '', effort: '' }, []);
  assert.equal(readSettings(w.root).agents?.[name], undefined);
  assert.equal(readSettings(w.root).instructions?.[name], 'Customer risks first', 'what was not named stays');
  assert.throws(() => customizeRole(w, name, { account: 'gone' }, []), /not a connected account/);
  assert.throws(() => customizeRole(w, name, { model: 'x; rm' , account: 'codex' }, [{ id: 'codex' }]), /not a model name/);
  assert.throws(() => customizeRole(w, name, { instructions: `use ghp_${'a1B2'.repeat(9)}` }, []), /secret/);
});

test('the company\'s Codex runs only as an account of its own, and an agent that cannot be kept apart is not offered', async () => {
  assert.match(whyNotApart('win32')!, /Linux/); assert.match(whyNotApart('linux', 1000)!, /root/); assert.equal(whyNotApart('linux', 0), undefined);
  assert.deepEqual(Object.keys(SERVER_ARGS).sort(), ['claude', 'codex']);
  assert.deepEqual([nextAccountId([], 'claude'), nextAccountId([{ id: 'chat' }], 'claude'), nextAccountId([], 'codex')], ['chat', 'chat-2', 'chat-codex']);
  assert.deepEqual(['chat', 'chat-3', 'chat-codex', 'chat-gemini', 'dev'].map(companyAgentOf), ['claude', 'claude', 'codex', undefined, undefined]);
  if (whyNotApart()) {
    let started = false;
    const r = await serverSpawner(async () => { started = true; return { code: 0, stdout: '', stderr: '' }; })('codex', [], { cwd: tmp(), env: { CODEX_HOME: tmp() } } as never);
    assert.deepEqual([r.code, started], [1, false], 'it does not fall back to running as the server');
  }
});
