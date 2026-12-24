/** `onecrew host`: run one onecrew for the whole company, and connect a person's own computer to it. */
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
import { resolve as personOf } from '../company/people.ts';
import { adoptCompany, firstRun, hostState, setupCode } from './first-run.ts';
import { ServerConnection } from './relay.ts';
import { ALLOWED, ALLOWS, allows, setAllows } from './remote-runs.ts';

export const HOST_HELP = `onecrew host serve --origin https://<address>   on a server, run onecrew for the whole company: the web app at that address, sign-in with GitHub, the chat and the hub
      [--host <addr>] [--port <n>] [--cert <file> --key <file>] [--people <folder>] [--behind-proxy] [--no-terminal]   without a certificate it makes its own, for a proxy in front that has the public one
onecrew host init [--from <owner/name>] [--company <name> --login <github user> --email <address> --client-id <id>]   on the server, name the company and its owner; the web page does the same with the setup code
onecrew host status   whether this folder's company server is set up, and the server this computer is connected to
onecrew host connect https://<address>   connect this computer to your company's server, signing in with GitHub
onecrew host runs [off|tests|all]   whether tests and release steps can be started on this computer from the company server: none, those before production, or every one
onecrew host disconnect   end the connection and its sign-in`;

const flag = (a: readonly string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 && a[i + 1] !== undefined && !a[i + 1]!.startsWith('--') ? a[i + 1] : undefined; };

export interface HostDeps { http?: Http; home?: string; /** Asks for what no flag gave; null refuses instead, for a screen that owns the keyboard. */ ask?: ((q: string) => Promise<string>) | null; env?: NodeJS.ProcessEnv }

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
      const c = new ServerConnection(home, deps.http), r = await c.connect(url);
      out(r.code);
      await r.done;
      out(`Connected to ${c.view().address}. While onecrew runs here, your agent answers your chat questions when the server has none.`);
      return 0;
    }
    if (sub === 'runs') { const now = ALLOWED[allows(home)]; out(args[1] ? setAllows(home, args[1]) : `${now[0]!.toUpperCase()}${now.slice(1)}. Change it: onecrew host runs ${ALLOWS.join('|')}`); return 0; }
    if (sub === 'disconnect') { await new ServerConnection(home, deps.http).disconnect(); out('This computer is no longer connected to a company server.'); return 0; }
    if (sub === 'init') return await init(args, root, home, out, deps);
    if (sub === 'serve') return await serve(args, root, home, env, out, deps);
    out(HOST_HELP);
    return sub === undefined || sub === 'help' ? 0 : 2;
  } catch (e) { out((e as Error).message); return 1; }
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
    terminal: !(args.includes('--no-terminal') || env.ONECREW_HOST_TERMINAL === 'off'), log: out, ...(deps.http ? { http: deps.http } : {}),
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
  return new Promise((ok) => {
    const stop = (): void => { void site.stop().then(() => { server.closeAllConnections(); server.close(() => ok(0)); }); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
