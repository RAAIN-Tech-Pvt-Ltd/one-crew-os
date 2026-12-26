// Discord hears answers with the bot token alone, and people link themselves in a chat app by writing to its bot.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, employees } from '../src/core/company/people.ts';
import { TELL, type Fetch } from '../src/core/delivery/services.ts';
import { chatAppStates, connectChatApp, hookEnv, linkMe, myLinks, type ChatAppsDesk } from '../src/core/host/chat-apps.ts';
import { useServerSecrets } from '../src/core/host/org-services.ts';
import { BotKeys, type Headers } from '../src/core/hub/chat.ts';
import { newLink, takeLink } from '../src/core/hub/chat-links.ts';
import { HOOKS, type HookContext } from '../src/core/hub/hooks.ts';
import { noteSent, repliesFor } from '../src/core/hub/replies.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-links-'));
const ORIGIN = 'https://crew.acme.test', BOT = `${'M'.repeat(26)}.Gabcde.${'x'.repeat(38)}`, TG = `123456789:${'A'.repeat(35)}`;
const keys = generateKeyPairSync('ed25519'), KEY = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const MAYA = '123456789012345678', NOW = Date.parse('2026-12-26T10:00:00Z');

async function world() {
  const root = tmp(), home = tmp(), env: NodeJS.ProcessEnv = {}, asked: { url: string; method: string; body: string }[] = [], linked: string[] = [];
  useServerSecrets(home, env);
  for (const [id, n] of [['maya', 1], ['sam', 2]] as const) addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.test`, department: 'x', position: 'x', authority: 'employee' });
  const fetch: Fetch = async (url, init) => {
    asked.push({ url, method: init.method ?? 'GET', body: String(init.body ?? '') });
    return new Response(JSON.stringify(url.endsWith('/applications/@me') ? { id: '223456789012345678', name: 'Crew', verify_key: KEY, interactions_endpoint_url: `${ORIGIN}/hooks/discord` } : url.endsWith('/getMe') ? { ok: true, result: { username: 'crew_bot' } } : { ok: true, id: '5' }));
  };
  const d: ChatAppsDesk = { root, home, env, origin: ORIGIN, fetch };
  const c = (now = NOW): HookContext => ({ root, home, audit: join(home, 'audit.jsonl'), http: (async () => { throw new Error('no'); }) as never, now: () => now, env: hookEnv(home, env), botKeys: new BotKeys((async () => { throw new Error('no'); }) as never), linked: (who, via) => { linked.push(`${who} ${via}`); } });
  const discord = async (body: object, o: { at?: number; bad?: boolean } = {}) => {
    const raw = JSON.stringify(body), at = String(Math.floor((o.at ?? NOW) / 1000)), sig = sign(null, Buffer.from(at + raw), keys.privateKey).toString('hex');
    const h: Headers = { 'x-signature-timestamp': at, 'x-signature-ed25519': o.bad ? '0'.repeat(128) : sig };
    return HOOKS.discord(c(), h, raw, '1.1.1.1');
  };
  return { root, home, d, c, discord, asked, linked, contact: (id: string) => employees(root).find((e) => e.id === id)!.contact };
}
const said = (r: { body?: unknown }): string => ((r.body as { data?: { content?: string } }).data?.content ?? '');

test('one Discord token sets the address for answers and the command, and only Discord is heard there', async () => {
  const { d, discord, asked } = await world();
  await connectChatApp(d, 'discord', { token: BOT });
  assert.equal(chatAppStates(d).find((a) => a.app === 'discord')!.answers, true);
  assert.deepEqual(asked.slice(1).map((a) => [a.method, a.url.split('/v10')[1]]), [['PATCH', '/applications/@me'], ['POST', '/applications/223456789012345678/commands']]);
  assert.match(asked[1]!.body, /crew\.acme\.test\/hooks\/discord/);
  assert.deepEqual(await discord({ type: 1 }), { status: 200, body: { type: 1 } });
  assert.equal((await discord({ type: 1 }, { bad: true })).status, 401);
  assert.equal((await discord({ type: 1 }, { at: NOW - 600_000 })).status, 401, 'an old request is not played back');
});

test('a person links themselves in Discord with a code, answers a message there, and a stranger is refused', async () => {
  const { d, discord, contact, linked, home } = await world();
  await connectChatApp(d, 'discord', { token: BOT });
  assert.deepEqual(myLinks(d, 'maya'), [{ app: 'discord', name: 'Discord', linked: false }]);
  const code = linkMe(d, 'discord', 'maya', NOW).code.replace('/onecrew code:', '');
  const run = (user: string, words: string) => discord({ type: 2, id: '9', member: { user: { id: user } }, data: { name: 'onecrew', options: [{ name: 'code', value: words }] } });
  assert.match(said(await run(MAYA, code)), /linked as maya/);
  assert.equal(contact('maya')!.discord, MAYA);
  assert.deepEqual(linked, ['maya discord']);
  assert.match(said(await run('323456789012345678', code)), /used or too old/, 'a code works once');
  assert.equal(myLinks(d, 'maya')[0]!.linked, true);

  assert.equal(((await discord({ type: 3, id: '10', user: { id: MAYA }, data: { custom_id: 'onecrew_reply' } })).body as { type: number }).type, 9);
  const answer = (user: string, id: string) => discord({ type: 5, id, user: { id: user }, data: { custom_id: 'onecrew_reply', components: [{ type: 1, components: [{ type: 4, custom_id: 'words', value: 'On my way' }] }] } });
  assert.match(said(await answer(MAYA, '11')), /nobody in OneCrew OS wrote to you/);
  noteSent(home, 'sam', { workspace: 'w', message: 'M-1', to: 'maya' }, NOW);
  assert.equal(said(await answer(MAYA, '12')), 'Sent.');
  assert.equal(repliesFor(home, 'sam', 'w')[0]!.words, 'On my way');
  assert.match(said(await answer('323456789012345678', '13')), /not linked/);
});

test('a code is for one app, lives fifteen minutes, is kept only as a hash, and cannot take an account that is taken', async () => {
  const { root, home, contact } = await world();
  const code = newLink(home, 'maya', 'telegram', NOW);
  assert.ok(!readFileSync(join(home, 'hub', 'chat-links.json'), 'utf8').includes(code));
  assert.match(takeLink(root, home, 'whatsapp', '+9779800000001', code, NOW)!.said, /used or too old/);
  assert.match(takeLink(root, home, 'telegram', '777001', code, NOW + 16 * 60_000)!.said, /used or too old/);
  assert.equal(takeLink(root, home, 'telegram', '777001', 'hello', NOW), undefined);
  assert.equal(takeLink(root, home, 'telegram', '777001', `Here: ${code}`, NOW)!.who, 'maya');
  const again = takeLink(root, home, 'telegram', '777001', newLink(home, 'sam', 'telegram', NOW), NOW)!;
  assert.match(again.said, /belongs to maya/);
  assert.equal(contact('sam'), undefined);
});

test('Telegram links with Start on the bot, and is answered in the same call', async () => {
  const { d, c, contact } = await world();
  await connectChatApp(d, 'telegram', { token: TG });
  const l = linkMe(d, 'telegram', 'maya', NOW);
  assert.match(l.url!, /^https:\/\/t\.me\/crew_bot\?start=join-[0-9a-f]{20}$/);
  const h = { 'x-telegram-bot-api-secret-token': c().env.ONECREW_TELEGRAM_WEBHOOK_SECRET! };
  const r = await HOOKS.telegram(c(), h, JSON.stringify({ update_id: 1, message: { text: `/start ${l.code}`, from: { id: 777001 }, chat: { id: 777001, type: 'private' } } }), 'x');
  assert.match((r.body as { text: string }).text, /linked as maya/);
  assert.equal(contact('maya')!.telegram, '777001');
  assert.throws(() => linkMe(d, 'teams', 'maya', NOW), /not connected here/);
});

test('a Discord message has a Reply button only where answers come back', async () => {
  for (const answers of [true, false]) {
    const sent: string[] = [];
    await TELL.discord({ to: MAYA, secret: 's', service: { secretEnv: 'X' }, fetch: async (url, init) => { sent.push(String(init.body ?? '')); return new Response(JSON.stringify(url.endsWith('@me') ? { interactions_endpoint_url: answers ? 'https://x.test' : null } : { id: '1' })); } }, 'Hi');
    assert.equal(sent.at(-1)!.includes('onecrew_reply'), answers);
  }
});
