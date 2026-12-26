import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, employees } from '../src/core/company/people.ts';
import { chatServices, type Fetch } from '../src/core/delivery/services.ts';
import { chatAppStates, connectChatApp, disconnectChatApp, hookEnv, teamsPackage, testChat, type ChatAppsDesk } from '../src/core/host/chat-apps.ts';
import { useServerSecrets } from '../src/core/host/org-services.ts';
import { messageCommand } from '../src/core/messages/cli.ts';
import { chatAppsApi } from '../src/web/chat-apps-page.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-chat-apps-'));
const ORIGIN = 'https://crew.acme.test';
const DISCORD = `${'M'.repeat(26)}.Gabcde.${'x'.repeat(38)}`, TELEGRAM = `123456789:${'A'.repeat(35)}`, META = 'E'.repeat(120), APP_SECRET = 'a'.repeat(32);
const APP = '11111111-2222-3333-4444-555555555555', TENANT = '66666666-7777-8888-9999-000000000000';

function desk(answers: Record<string, unknown>, origin: string | undefined = ORIGIN) {
  const home = tmp(), root = tmp(), env: NodeJS.ProcessEnv = {}, asked: { url: string; init: RequestInit }[] = [];
  useServerSecrets(home, env);
  const fetch: Fetch = async (url, init) => {
    asked.push({ url, init });
    const hit = Object.entries(answers).find(([k]) => url.includes(k));
    return new Response(JSON.stringify(hit ? hit[1] : { message: 'no' }), { status: hit && !(hit[1] as { bad?: boolean }).bad ? 200 : 401 });
  };
  const d: ChatAppsDesk = { root, home, env, fetch, ...(origin ? { origin } : {}) };
  /** Every file of the company and the server, to look for a secret in. */
  const kept = (dir: string): string => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n');
  return { d, asked, env, files: () => kept(root) + kept(home) };
}
const at = (d: ChatAppsDesk, app: string) => chatAppStates(d).find((x) => x.app === app)!;

test('Discord is connected with one token, tried first, and the secret is in no readable file', async () => {
  const { d, files } = desk({ '/applications/@me': { id: '123456789012345678', name: 'Acme crew' } });
  await assert.rejects(connectChatApp(d, 'discord', { token: 'nonsense' }), /not a Discord bot token/);
  assert.match(await connectChatApp(d, 'discord', { token: DISCORD }), /connected as Acme crew/);
  assert.deepEqual(chatServices(d.root).discord, { secretEnv: 'DISCORD_BOT_TOKEN' });
  assert.match(at(d, 'discord').link!, /client_id=123456789012345678&scope=bot%20applications\.commands&permissions=0/);
  assert.equal(at(d, 'discord').answers, false);
  assert.ok(!files().includes(DISCORD));
  await disconnectChatApp(d, 'discord');
  assert.equal(chatServices(d.root).discord, undefined);
  assert.equal(at(d, 'discord').connected, false);
});

test('a token the service refuses changes nothing', async () => {
  const { d, files } = desk({ '/applications/@me': { bad: true, message: '401: Unauthorized' } });
  await assert.rejects(connectChatApp(d, 'discord', { token: DISCORD }), /Unauthorized/);
  assert.equal(chatServices(d.root).discord, undefined);
  assert.ok(!files().includes('DISCORD_BOT_TOKEN'));
});

test('Telegram sends answers to the server with a secret of their own; on a computer it only sends', async () => {
  const { d, asked, env } = desk({ '/getMe': { ok: true, result: { username: 'acme_bot' } }, '/setWebhook': { ok: true, result: true } });
  await connectChatApp(d, 'telegram', { token: TELEGRAM });
  const set = JSON.parse(String(asked.find((a) => a.url.endsWith('/setWebhook'))!.init.body)) as { url: string; secret_token: string };
  assert.equal(set.url, `${ORIGIN}/hooks/telegram`);
  assert.equal(hookEnv(d.home, env).ONECREW_TELEGRAM_WEBHOOK_SECRET, set.secret_token, 'the hub checks the same secret, without a restart');
  assert.equal(at(d, 'telegram').answers, true);

  const refused = desk({ '/getMe': { ok: true, result: { username: 'acme_bot' } }, '/setWebhook': { bad: true, description: 'bad webhook' } });
  await assert.rejects(connectChatApp(refused.d, 'telegram', { token: TELEGRAM }), /bad webhook/);
  assert.equal(chatServices(refused.d.root).telegram, undefined);
  assert.equal(hookEnv(refused.d.home, refused.env).ONECREW_TELEGRAM_WEBHOOK_SECRET, undefined);

  const own = desk({ '/getMe': { ok: true, result: { username: 'acme_bot' } } }, '');
  await connectChatApp(own.d, 'telegram', { token: TELEGRAM });
  assert.ok(!own.asked.some((a) => a.url.endsWith('/setWebhook')));
  assert.equal(at(own.d, 'telegram').answers, false);
});

test('WhatsApp finds the number, and says what is left to set at Meta', async () => {
  const token = { data: { app_id: '1234567890', is_valid: true, expires_at: 0, granular_scopes: [{ scope: 'whatsapp_business_messaging', target_ids: ['55555'] }] } };
  const { d, env, files } = desk({ '/debug_token': token, '/55555/phone_numbers': { data: [{ id: '99999', display_phone_number: '+977 980-0000000' }] }, '/55555/subscribed_apps': { success: true } });
  const b = { appId: '1234567890', appSecret: APP_SECRET, token: META };
  await assert.rejects(connectChatApp(d, 'whatsapp', { ...b, appId: '2234567890' }), /belongs to another app/);
  await connectChatApp(d, 'whatsapp', b);
  assert.deepEqual(chatServices(d.root).whatsapp, { secretEnv: 'WHATSAPP_TOKEN', phoneId: '99999' });
  const s = at(d, 'whatsapp');
  assert.equal(s.paste!.address, `${ORIGIN}/hooks/whatsapp`);
  assert.equal(hookEnv(d.home, env).ONECREW_WHATSAPP_VERIFY_TOKEN, s.paste!.word);
  assert.equal(s.answers, false, 'nothing is claimed that Meta was not told');
  assert.ok(!files().includes(META) && !files().includes(APP_SECRET));

  const two = desk({ '/debug_token': token, '/phone_numbers': { data: [{ id: '11111', display_phone_number: '+1 555' }, { id: '22222', display_phone_number: '+1 666' }] }, '/subscribed_apps': { success: true } });
  await assert.rejects(connectChatApp(two.d, 'whatsapp', b), /which number to send from: \+1 555, \+1 666/);
  await connectChatApp(two.d, 'whatsapp', { ...b, number: '+1666' });
  assert.equal(chatServices(two.d.root).whatsapp!.phoneId, '22222');
});

test('Teams is tried at Microsoft, and its app is a zip Teams can open', async () => {
  const { d } = desk({ '/oauth2/v2.0/token': { access_token: 't' } });
  await assert.rejects(connectChatApp(d, 'teams', { appId: APP, tenantId: TENANT, secret: APP }), /Value, not its Secret ID/);
  assert.equal(teamsPackage(d.root, ORIGIN, 'Acme'), undefined);
  await connectChatApp(d, 'teams', { appId: APP, tenantId: TENANT, secret: 's'.repeat(40) });
  const zip = join(tmp(), 'app.zip');
  writeFileSync(zip, teamsPackage(d.root, ORIGIN, 'Acme')!);
  const read = 'import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({"names":z.namelist(),"manifest":json.loads(z.read("manifest.json")),"png":z.read("color.png")[:4].hex()}))';
  let out: string;
  try { out = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', read, zip], { encoding: 'utf8' }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  const z = JSON.parse(out) as { names: string[]; manifest: { bots: { botId: string }[] }; png: string };
  assert.deepEqual(z.names, ['manifest.json', 'color.png', 'outline.png']);
  assert.equal(z.manifest.bots[0]!.botId, APP);
  assert.equal(z.png, '89504e47');
});

test('a test message goes to the person who asks, and only an owner or administrator connects or names people', async () => {
  const { d, asked } = desk({ '/applications/@me': { id: '123456789012345678', name: 'Acme' }, '/users/@me/channels': { id: '777' }, '/channels/777/messages': { id: '1' } });
  const person = (id: string, githubId: number, authority: 'company_owner' | 'employee') => addEmployee(d.root, { id, githubId, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority });
  person('boss', 1, 'company_owner'); person('dev', 2, 'employee');
  await connectChatApp(d, 'discord', { token: DISCORD });
  await assert.rejects(testChat(d, 'discord', 'boss'), /People in chat apps/);
  const api = (me: string) => chatAppsApi({ root: d.root, home: d.home, me, origin: ORIGIN, fetch: d.fetch!, secrets: { get: () => DISCORD } as never });
  await assert.rejects(async () => api('dev').actions['people-contact']!.run({ id: 'dev', discord: '123456789012345679' }), /company owner or system administrator/);
  await assert.rejects(async () => api('dev').actions['chat-app-connect']!.run({ app: 'discord', token: DISCORD }), /company owner or system administrator/);
  await api('boss').actions['people-contact']!.run({ id: 'boss', discord: '123456789012345679' });
  assert.equal(employees(d.root).find((e) => e.id === 'boss')!.contact!.discord, '123456789012345679');
  assert.match(((await api('boss').actions['chat-app-test']!.run({ app: 'discord' })) as { said: string }).said, /Sent/);
  assert.match(String(asked.at(-1)!.init.body), /OneCrew OS is connected/);
  assert.ok(!JSON.stringify(await api('boss').endpoints['chat-apps']!(new URLSearchParams())).includes(DISCORD));
});

test('the terminal connects the same way, from an environment variable, and refuses an agent', async () => {
  const { d, env } = desk({ '/applications/@me': { id: '123456789012345678', name: 'Acme crew' } }, ''), out: string[] = [];
  const io = { home: d.home, fetch: d.fetch!, out: (t: string) => { out.push(t); } };
  assert.equal(await messageCommand(['connect', 'discord', '--token-env', 'MY_TOKEN'], d.root, { ...io, env: { ...env, MY_TOKEN: DISCORD, CLAUDECODE: '1' } }), 1);
  assert.equal(await messageCommand(['connect', 'discord', '--token-env', 'MY_TOKEN'], d.root, { ...io, env: { ...env, MY_TOKEN: DISCORD } }), 0, out.join('\n'));
  assert.equal(await messageCommand(['disconnect', 'discord'], d.root, { ...io, env }), 0);
  assert.match(out.join('\n'), /refused: a person[\s\S]*connected as Acme crew[\s\S]*no longer connected/);
});
