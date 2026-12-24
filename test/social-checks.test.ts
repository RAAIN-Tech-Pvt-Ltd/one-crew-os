/** What is checked before anyone is asked to approve a post (#383). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archive, list, propose } from '../src/core/company/decisions.ts';
import { check, publicAddress, says } from '../src/core/social/checks.ts';
import { lengthOf } from '../src/core/social/platforms.ts';
import { roadmapNames, unreleasedNames } from '../src/core/social/sources.ts';
import { tick } from '../src/core/social/tick.ts';
import type { AccountId } from '../src/core/social/types.ts';
import { answer, social } from './fixtures/social.ts';

const KEY = `sk-${'a1B2'.repeat(8)}`;
const variant = (account: AccountId, text: string, title?: string) => ({ account, text, ...(title ? { title } : {}), media: [] });

test('a draft over X\'s length is written once more, and passes when it is shorter', async (t) => {
  const s = social({ plan: { accounts: ['x:acme'] }, replies: [answer(['x:acme'], 'a'.repeat(281)), answer(['x:acme'], 'Short enough.')] });
  t.after(() => s.store.close());
  assert.deepEqual((await tick(s.deps)).written, ['P-1']);
  assert.equal(s.prompts.length, 2);
  assert.match(s.prompts[1]!, /the text is 281 characters on X, which takes 280/);
  assert.equal(s.store.post('P-1').versions[0]!.variants[0]!.text, 'Short enough.');
});

test('a draft that fails twice stops there, with the reason, and asks no one to approve it', async (t) => {
  const s = social({ plan: { accounts: ['x:acme'] }, replies: [answer(['x:acme'], 'a'.repeat(300))] });
  t.after(() => s.store.close());
  assert.deepEqual((await tick(s.deps)).blocked, ['P-1']);
  assert.equal(s.prompts.length, 2);
  assert.deepEqual([s.store.post('P-1').state, s.store.post('P-1').problems], ['blocked', ['x:acme: the text is 300 characters on X, which takes 280']]);
});

test('something the decision register holds back stops the post until it is released', async (t) => {
  const s = social({ replies: [answer(['x:acme', 'linkedin:acme'], 'Exports are fast, and Team  Spaces is coming.')] });
  t.after(() => s.store.close());
  const d = propose(s.root, { title: 'Team spaces', action: 'unreleased', by: { id: 'maya', kind: 'human' } });
  assert.deepEqual((await tick(s.deps)).blocked, ['P-1']);
  assert.deepEqual(s.store.post('P-1').problems, [`x:acme: it mentions "Team spaces", which is not released yet (decision ${d.id})`, `linkedin:acme: it mentions "Team spaces", which is not released yet (decision ${d.id})`]);
  assert.match(s.prompts[0]!, /These are not public yet[^\n]*Team spaces/);
  archive(s.root, d.id);
  assert.deepEqual([list(s.root)[0]!.status, unreleasedNames(s.root)], ['archived', []]);
});

test('a credential in a source never reaches the model or the draft', async (t) => {
  const s = social({ files: { 'docs/export.md': `# Export\n\nCall it with ${KEY} from the console.\n` } });
  t.after(() => s.store.close());
  // The worst case: a model that repeats everything it was given.
  s.deps.writer = () => async (prompt) => { s.prompts.push(prompt); return answer(['x:acme', 'linkedin:acme'], prompt.slice(prompt.indexOf('Call it'), prompt.indexOf('console.'))); };
  await tick(s.deps);
  assert.ok(s.prompts.length && s.prompts.every((p) => !p.includes(KEY)));
  assert.doesNotMatch(JSON.stringify(s.store.posts()), new RegExp(KEY));
  assert.match(s.store.post('P-1').versions[0]!.variants[0]!.text, /\[withheld\]/);
  assert.match((await check([variant('x:acme', `use ${KEY}`)], { banned: [], unreleased: [] })).join(), /looks like an API key/);
});

test('banned words, dead links, private addresses and a missing title are each named', async () => {
  const rules = { banned: ['best in the world'], unreleased: [] };
  const status: Record<string, number> = { 'https://acme.dev/ok': 200, 'https://acme.dev/gone': 404, 'https://acme.dev/login': 403 };
  const said = await check([
    variant('linkedin:acme', 'The BEST in the\nworld. https://acme.dev/ok, https://acme.dev/gone. https://acme.dev/login http://acme.dev https://localhost/x https://10.0.0.1/a'),
    variant('youtube:acme', 'A film'), variant('instagram:acme', 'See https://acme.dev/ok'),
  ], rules, { probe: async (u) => status[u] ?? 200 });
  assert.deepEqual(said, [
    'linkedin:acme: it says "best in the world", which the company does not allow (.onecrew/social.json)',
    'youtube:acme: YouTube needs a title',
    'instagram:acme: links do not work in an Instagram caption',
    'linkedin:acme: the link https://acme.dev/gone answers 404',
    'linkedin:acme: the link http://acme.dev must start with https://',
    'linkedin:acme: the link https://localhost/x does not lead to a public site',
    'linkedin:acme: the link https://10.0.0.1/a does not lead to a public site',
  ]);
  assert.equal(says('Teams', 'team'), false);
  assert.equal(publicAddress('https://user:pw@acme.dev'), 'holds a sign-in');
});

test('X counts a link as 23, an emoji as 2 and Japanese twice; TikTok counts UTF-16 units', () => {
  assert.equal(lengthOf('x', 'see https://acme.dev/a/very/long/address/that/goes/on/and/on'), 4 + 23);
  assert.equal(lengthOf('x', 'hi 👨‍👩‍👧 🇳🇵'), 3 + 2 + 1 + 2);
  assert.equal(lengthOf('x', '日本'), 4);
  assert.equal(lengthOf('linkedin', '日本 é'), 4);
  assert.equal(lengthOf('tiktok', '🇳🇵'), 4);
});

test('a roadmap names what is not out yet, not what is done or a single plain word', () => {
  assert.deepEqual(roadmapNames('# Roadmap\n\n## Released\n- Fast export\n\n## Next\n- **Teams**: shared work\n- Offline mode - for planes\n- [x] Dark theme\n- Speed\n\n## Notes\n- Something else\n'), ['Teams', 'Offline mode']);
});
