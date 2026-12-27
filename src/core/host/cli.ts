/** `onecrew host`: run one onecrew for the whole company, and connect a person's own computer to it. */
import { carryHere, talksOf, type Talk } from './conversations.ts';
import { connectedAccounts } from '../agentpane/connect.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { setConversations, setSync, syncLine, syncOnce, syncView } from './sync.ts';
import { VERSION } from '../daemon/supervisor.ts';
import { settle } from '../update/job.ts';
import { checkReleases } from '../update/releases.ts';
import { confirmVersion, readCurrent, START_AGAIN } from '../update/server-version.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer as createHttps } from 'node:https';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { appendAudit, auditFile } from '../hub/audit.ts';
import { listenerProblems } from '../hub/server.ts';
import type { Http } from '../hub/signin.ts';
import { dataHome } from '../paths.ts';
import { saveCompany } from './company-git.ts';
import { openBackup, restoreBackup } from '../company/backup.ts';
import { useStaffHome } from '../company/home.ts';
import { resolve as personOf } from '../company/people.ts';
import { adoptCompany, firstRun, hostState, setupCode } from './first-run.ts';
import { CompanyView, describe, fields, type CompanySession, type Fetch } from './company-view.ts';
import { ServerConnection } from './relay.ts';
import { ALLOWED, ALLOWS, allows, setAllows } from './remote-runs.ts';

export const HOST_HELP = `onecrew host serve --origin https://<address>   on a server, run onecrew for the whole company: the web app at that address, sign-in with GitHub, the chat and the hub
      [--host <addr>] [--port <n>] [--cert <file> --key <file>] [--people <folder>] [--behind-proxy] [--no-terminal]   without a certificate it makes its own, for a proxy in front that has the public one
onecrew host init [--from <owner/name>] [--company <name> --login <github user> --email <address> --client-id <id>]   on the server, name the company and its owner; the web page does the same with the setup code
onecrew host status   whether this folder's company server is set up, and the server this computer is connected to
onecrew host sync [now|on|off]   what this computer sends the company server by itself, and when it last did: names, counts and states of your work; clocking in offline is sent later
onecrew host sync conversations on|off   whether your agent conversations and notes are kept there too, for you alone; connecting turns it on
onecrew host conversations [open <number>]   your agent conversations on the server from every computer, and carrying one on here
onecrew host connect https://<address>   connect this computer to your company's server, signing in with GitHub
onecrew host runs [off|tests|all]   whether tests and release steps can be started on this computer from the company server: none, those before production, or every one
onecrew host show [<page>] [<name>=<value>...] [--json]   what the company server holds, read from here as you: people, decisions, roles, inbox, runs, github-repos and more; without a page it lists them
onecrew host do [<action>] [<name>=<value>...] [--yes]   do what you may do on the company server from here; without an action it lists them, and what changes something asks first
onecrew host restore <file> [--yes]   on the server, put a backup's staff records, hours and leave in place of what is there; it asks for the recovery key and keeps what was there beside it
onecrew host disconnect   end the connection and its sign-in`;

const flag = (a: readonly string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 && a[i + 1] !== undefined && !a[i + 1]!.startsWith('--') ? a[i + 1] : undefined; };

export interface HostDeps { http?: Http; /** Replaced in tests: the calls to the company server's pages. */ server?: Fetch; home?: string; /** Asks for what no flag gave; null refuses instead, for a screen that owns the keyboard. */ ask?: ((q: string) => Promise<string>) | null; env?: NodeJS.ProcessEnv }

/** A certificate for the stretch between the proxy and this server. The public one stays with the proxy. */
function ownCertificate(home: string): { cert: string; key: string } {
  const dir = join(home, 'host', 'tls'), cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem');
  if (existsSync(cert) && existsSync(key)) return { cert, key };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650', '-subj', '/CN=onecrew', '-keyout', key, '-out', cert], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`a certificate could not be made (${(r.error?.message ?? r.stderr).trim().split('\n').at(-1)}); give one with --cert and --key`);
  spawnSync('chmod', ['600', key], { windowsHide: true });
  return { cert, key };
}

export async function hostCommand(args: string[], root: string, out: (t: string) => void, deps: HostDeps = {}): Promise<number> {
  const sub = args[0], home = deps.home ?? dataHome(), env = deps.env ?? process.env;
  try {
    if (sub === 'status') {
      const s = hostState(root), c = new ServerConnection(home).view();
      out(s.ready ? `The company server for ${s.company ?? root} is set up; ${s.owner} is the owner.` : 'No company server is set up in this folder.');
      out(c.address ? `This computer is connected to ${c.address}${c.signedIn ? '.' : ', but the sign-in ended: onecrew host connect ' + c.address}` : 'This computer is not connected to a company server.');
      return 0;
    }
    if (sub === 'connect') {
      const url = args[1];
      if (!url) { out(HOST_HELP); return 2; }
      if (!syncView(home).conversations) out('Once connected, your agent conversations and notes are kept on that server too, for you alone. To keep them only here: onecrew host sync conversations off');
      const c = new ServerConnection(home, deps.http), r = await c.connect(url);
      out(r.code);
      await r.done;
      out(`Connected to ${c.view().address}. While onecrew runs here, your agent answers your chat questions when the server has none.`);
      return 0;
    }
    if (sub === 'runs') { const now = ALLOWED[allows(home)]; out(args[1] ? setAllows(home, args[1]) : `${now[0]!.toUpperCase()}${now.slice(1)}. Change it: onecrew host runs ${ALLOWS.join('|')}`); return 0; }
    if (sub === 'show' || sub === 'do') return await there(sub, args.slice(1), home, out, deps);
    if (sub === 'sync') {
      const word = args[1];
      if (word === 'conversations' && (args[2] === 'on' || args[2] === 'off')) { out(setConversations(home, args[2] === 'on')); return 0; }
      if (word === 'on' || word === 'off') { out(setSync(home, word === 'on')); return 0; }
      if (word === 'now') { out((await syncOnce(root, home, { ...(deps.http ? { http: deps.http } : {}), ...(deps.server ? { view: new CompanyView(home, deps.server) } : {}) })) ? 'Synced.' : 'There was nothing new to send.'); return 0; }
      if (word !== undefined) { out(HOST_HELP); return 2; }
      out(syncLine(syncView(home)));
      return 0;
    }
    if (sub === 'conversations') return await talks(args.slice(1), root, home, out, deps);
    if (sub === 'disconnect') { await new ServerConnection(home, deps.http).disconnect(); out('This computer is no longer connected to a company server.'); return 0; }
    if (sub === 'init') return await init(args, root, home, out, deps);
    if (sub === 'restore') return await restore(args.slice(1), root, home, out, deps);
    if (sub === 'serve') return await serve(args, root, home, env, out, deps);
    out(HOST_HELP);
    return sub === undefined || sub === 'help' ? 0 : 2;
  } catch (e) { out((e as Error).message); return 1; }
}

/** Opens the backup and says what is in it before anything is replaced. */
async function restore(args: string[], root: string, home: string, out: (t: string) => void, deps: HostDeps): Promise<number> {
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) { out(HOST_HELP); return 2; }
  if (deps.ask === null || (deps.ask === undefined && !process.stdin.isTTY)) throw new Error('run it in a terminal: it asks for the recovery key, which is never given on the command line');
  const rl = deps.ask ? undefined : createInterface({ input: process.stdin, output: process.stdout }), ask = deps.ask ?? ((t: string) => rl!.question(t));
  try {
    const bytes = readFileSync(resolve(file)), key = (await ask('Recovery key: ')).trim(), b = openBackup(bytes, key);
    out(`A backup of ${b.at.slice(0, 16).replace('T', ' ')} UTC: ${b.people} people, ${b.files.size} files, all whole.`);
    if (!args.includes('--yes') && !/^y(es)?$/i.test((await ask('Put it in place of what is here? Stop the server first. (y/n) ')).trim())) { out('Nothing was changed.'); return 0; }
    useStaffHome(root, home);
    for (const l of restoreBackup(root, home, bytes, key)) out(`${l}.`);
    out('Restored. Start the server again.');
    return 0;
  } finally { rl?.close(); }
}

/** The person's agent conversations on the server, and carrying one on here. */
async function talks(args: string[], root: string, home: string, out: (t: string) => void, deps: HostDeps): Promise<number> {
  const view = new CompanyView(home, deps.server), { conversations: all } = await view.take<{ conversations: ReturnType<typeof talksOf> }>('GET', 'read/my-conversations');
  const listed = all.filter((t) => t.id !== 'notes');
  if (!args.length) {
    if (!listed.length) { out('No conversation of yours is on the server yet. onecrew host sync says what is sent.'); return 0; }
    for (const [i, t] of listed.slice(0, 40).entries()) out(`${String(i + 1).padStart(3)}  ${new Date(t.at).toISOString().slice(0, 16).replace('T', ' ')}  ${t.computer} ${t.workspace}  ${t.title}`);
    out('Carry one on here: onecrew host conversations open <number> [--account <name>]');
    return 0;
  }
  const t = listed[Number(args[1]) - 1];
  if (args[0] !== 'open' || !t) { out('onecrew host conversations [open <number> [--account <name>]]'); return 2; }
  const accounts = connectedAccounts(), want = flag(args, 'account');
  const account = want ? accounts.find((a) => a.id === want) : accounts.find((a) => a.provider === t.provider) ?? accounts[0];
  if (!account) { out(want ? `No coding agent account is called ${want} here.` : 'Connect a coding agent on this computer first: onecrew account add'); return 1; }
  const s = carryHere(new PaneStore(root, home), await view.take<Talk>('GET', `read/my-conversation?key=${encodeURIComponent(t.key)}`), { id: account.id, provider: account.provider as 'claude' });
  out(`${s.id} carries on "${t.title}" with ${account.id}. Open the Agents tab and choose it, or type: session ${s.id.slice(1)}`);
  return 0;
}

/** The company server's pages and actions, from this computer. */
async function there(sub: 'show' | 'do', args: string[], home: string, out: (t: string) => void, deps: HostDeps): Promise<number> {
  const view = new CompanyView(home, deps.server), words = args.filter((a) => !a.startsWith('--')), name = words[0], given = fields(words.slice(1));
  const s = await view.take<CompanySession>('GET', 'read/session');
  if (!name) { out(sub === 'show' ? `Pages of ${s.host.company}: ${s.reads.join(', ')}` : `What ${s.host.you} may do on ${s.host.company}: ${s.actions.map((a) => a.name).join(', ')}`); return 0; }
  if (!/^[\w-]+$/.test(name)) { out(HOST_HELP); return 2; }
  if (sub === 'show') {
    if (!s.reads.includes(name)) { out(`There is no page '${name}' for you there. There are: ${s.reads.join(', ')}`); return 2; }
    const data = await view.take('GET', `read/${name}?${new URLSearchParams(Object.entries(given).map(([k, v]) => [k, String(v)]))}`);
    out(args.includes('--json') ? JSON.stringify(data, null, 2) : describe(data).join('\n'));
    return 0;
  }
  const action = s.actions.find((a) => a.name === name);
  if (!action) { out(`You cannot do '${name}' there. You can: ${s.actions.map((a) => a.name).join(', ')}`); return 2; }
  if (action.confirm && !args.includes('--yes')) {
    const q = `${name} on ${new URL(view.address()!).host}${words.length > 1 ? `, with ${words.slice(1).join(' ')}` : ''}`;
    if (deps.ask === null || (deps.ask === undefined && !process.stdin.isTTY)) { out(`This changes the company server: ${q}. Add --yes to do it.`); return 2; }
    const rl = deps.ask ? undefined : createInterface({ input: process.stdin, output: process.stdout });
    const said = await (deps.ask ?? ((t: string) => rl!.question(t)))(`${q}? (y/n) `);
    rl?.close();
    if (!/^y(es)?$/i.test(said.trim())) { out('Nothing was changed.'); return 0; }
  }
  const r = await view.take<{ result?: { said?: string; result?: string } | null }>('POST', `do/${name}`, { ...given, ...(action.confirm ? { confirm: true } : {}) });
  out(r.result?.said ?? r.result?.result ?? 'Done.');
  return 0;
}

async function init(args: string[], root: string, home: string, out: (t: string) => void, deps: HostDeps): Promise<number> {
  const from = flag(args, 'from');
  if (from) { adoptCompany(root, from); out(`The company repository ${from} is in ${root}.`); }
  const s = hostState(root);
  if (s.ready) { out(`Already set up: ${s.owner} is the owner.`); return 0; }
  let rl: ReturnType<typeof createInterface> | undefined;
  const ask = deps.ask !== undefined ? deps.ask : (process.stdin.isTTY ? (q: string) => (rl ??= createInterface({ input: process.stdin, output: process.stdout })).question(q) : undefined);
  const get = async (name: string, q: string): Promise<string> => { const v = flag(args, name) ?? (ask ? (await ask(`${q}: `)).trim() : ''); if (!v) throw new Error(`--${name} is needed`); return v; };
  try {
    const who = s.owner ? {} : { company: await get('company', 'Company name'), login: await get('login', "The company owner's GitHub username"), email: await get('email', 'Their email address') };
    if (!s.clientId && !flag(args, 'client-id')) out('People sign in with GitHub through an OAuth app your company registers once, with device flow turned on: https://github.com/settings/applications/new');
    const done = await firstRun(root, home, { ...who, ...(s.clientId ? {} : { clientId: await get('client-id', 'Its client id') }), ...(flag(args, 'id') ? { id: flag(args, 'id')! } : {}) }, deps.http);
    const owner = personOf(root, done.owner!)!.employee, r = saveCompany(root, owner, 'Set up the company server');
    appendAudit(auditFile(home), { who: 'setup', what: 'first setup', scope: 'company', outcome: 'ok', from: 'terminal', detail: owner.id });
    if (r.problem) out(`Not saved to git: ${r.problem}`);
    out(`${done.company ?? 'The company'} is set up; ${done.owner} signs in with GitHub at the server's address.`);
    return 0;
  } finally { rl?.close(); }
}

async function serve(args: string[], root: string, home: string, env: NodeJS.ProcessEnv, out: (t: string) => void, deps: HostDeps): Promise<number> {
  const origin = flag(args, 'origin') ?? env.ONECREW_HOST_ORIGIN ?? '';
  const given = { cert: flag(args, 'cert') ?? '', key: flag(args, 'key') ?? '' };
  mkdirSync(root, { recursive: true });
  const tls = given.cert || given.key ? given : ownCertificate(home);
  const listen = { root, host: flag(args, 'host') ?? env.ONECREW_HOST_LISTEN ?? '127.0.0.1', port: Number(flag(args, 'port') ?? env.ONECREW_HOST_PORT ?? 8443), origin, ...tls };
  const problems = origin ? listenerProblems(listen, !hostState(root).ready) : ['--origin https://<address> is needed: the address people open'];
  if (problems.length) { out(`The company server did not start:\n- ${problems.join('\n- ')}`); return 1; }
  // Only an address the proxy set is believed, and only when the administrator said a proxy is there.
  const proxied = args.includes('--behind-proxy') || env.ONECREW_HOST_PROXY === '1';
  const { createHosted } = await import('../../web/hosted.ts');
  const site = createHosted({
    root, home, folder: join(home, 'host', 'reports'), origin: new URL(origin).origin, people: resolve(flag(args, 'people') ?? env.ONECREW_HOST_PEOPLE ?? join(home, 'people')),
    terminal: !(args.includes('--no-terminal') || env.ONECREW_HOST_TERMINAL === 'off'), log: (t) => out(`${new Date().toISOString()} ${t}`), ...(deps.http ? { http: deps.http } : {}),
    ...(proxied ? { clientAddress: (req) => String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || (req.socket.remoteAddress ?? 'unknown') } : {}),
  });
  const server = createHttps({ cert: readFileSync(tls.cert), key: readFileSync(tls.key) }, (req, res) => void site.handle(req, res));
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(listen.port, listen.host, ok); });
  site.start();
  appendAudit(auditFile(home), { who: 'server', what: 'listener started', scope: 'company', outcome: 'ok', detail: `${listen.host}:${listen.port} as ${origin}` });
  out(`The company server listens on ${listen.host}:${listen.port} (TLS) and answers as ${origin}.`);
  if (!hostState(root).ready) out(`It is not set up yet. Open ${origin} and type this setup code: ${setupCode(home)}`);
  const no = site.members.why();
  if (no) out(`People's own jobs are off here: ${no}.`);
  const versions = env.ONECREW_APP_DIR;
  void checkReleases();
  setInterval(() => void checkReleases(), 60 * 60_000).unref();
  if (versions) { confirmVersion(versions); settle(versions); }
  return new Promise((ok) => {
    let ending = false;
    const stop = (code = 0): void => { if (ending) return; ending = true; void site.stop().then(() => { server.closeAllConnections(); server.close(() => ok(code)); }); };
    // Another version was chosen, on the page or in a terminal: end, and `start.mjs` begins that one.
    const chosen = (): boolean => { const c = versions ? readCurrent(versions) : undefined; return c?.trial === true && c.version !== VERSION; };
    if (versions) setInterval(() => { if (!ending && chosen()) { out(`Restarting with ${readCurrent(versions)!.version}.`); stop(START_AGAIN); } }, 1000).unref();
    process.once('SIGINT', () => stop());
    process.once('SIGTERM', () => stop());
  });
}
