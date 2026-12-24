/** A waiting post, its company's hub on a real local socket, and a network that keeps what was sent to chat services. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { importSnapshot, resolve, setContact, type Contact } from '../../src/core/company/people.ts';
import { addRepo, addUnit } from '../../src/core/company/scopes.ts';
import type { AskDesk } from '../../src/core/social/ask.ts';
import { auditFile, readAudit } from '../../src/core/hub/audit.ts';
import { createHubHandler } from '../../src/core/hub/server.ts';
import { createSession, sessionsFile } from '../../src/core/hub/sessions.ts';
import type { Http } from '../../src/core/hub/signin.ts';
import { setHubAddress } from '../../src/core/hub/client.ts';
import { tick } from '../../src/core/social/tick.ts';
import { memorySecrets } from './secrets.ts';
import { people, social } from './social.ts';

export const HUB = 'https://hub.acme.test';
export interface Sent { url: string; headers: Record<string, string>; body: string; json: Record<string, unknown>; form?: FormData }

/** Gives the plan an owner who may read the repository: in a company, a post's documents are read as that person. */
export function owned(s: Pick<ReturnType<typeof social>, 'root' | 'store' | 'plan'>): void {
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/site.git'], { cwd: s.root });
  addUnit(s.root, 'department', 'marketing', {}); addUnit(s.root, 'product', 'site', { parent: 'marketing' }); addUnit(s.root, 'project', 'web', { parent: 'site', lead: 'olive' }); addRepo(s.root, 'web', 'acme/site');
  importSnapshot(s.root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'all', members: [1], repos: [{ repo: 'acme/site', permission: 'write' }] }] });
  s.store.changePlan(s.plan.id, (p) => ({ ...p, owner: 'olive' }));
}

/** The company hub on a real local socket: its own data folder, the workspace's registry, and sam's computer signed in to it. */
export async function hubFor(s: { root: string; home: string; now: () => number }, env: NodeJS.ProcessEnv, http: Http, signIn = true) {
  const hubHome = `${s.home}-hub`;
  let handler: ReturnType<typeof createHubHandler> | undefined;
  const server = createServer((req, res) => void handler!(req, res));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  handler = createHubHandler({ root: s.root, folder: join(hubHome, 'reports'), home: hubHome, origin, http, now: s.now, env });
  if (signIn) {
    setHubAddress(HUB, s.home);
    const f = join(s.home, 'hub', 'remote', 'hub.acme.test.session');
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, createSession(sessionsFile(hubHome), resolve(s.root, 'sam')!, s.now()));
  }
  const hub: Http = (url, init) => fetch(url.replace(HUB, origin), init as RequestInit);
  return { hub, origin, hubHome, server };
}

export async function chat(o: { hubGet?: (url: string) => unknown; ask: object; contacts: Record<string, Contact>; env: NodeJS.ProcessEnv; hub?: boolean; reply?: (url: string, n: number) => { status: number; body: unknown } | undefined; social?: Parameters<typeof social>[0]; settings?: object }) {
  const s = social(o.social);
  await tick(s.deps);
  people(s.root);
  for (const [id, contact] of Object.entries(o.contacts)) setContact(s.root, id, contact);
  mkdirSync(join(s.root, '.onecrew'), { recursive: true });
  writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1, ...o.settings }));
  writeFileSync(join(s.root, '.onecrew', 'chat.json'), JSON.stringify({ version: 1, services: o.ask }));
  const toPerson: Sent[] = [];
  const { hub, origin, hubHome, server } = await hubFor(s, o.env, async (url, init) => { if (init.method === 'GET') return { status: 200, json: async () => o.hubGet?.(url) ?? {} }; toPerson.push({ url, headers: init.headers, body: String(init.body ?? ''), json: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> }); return { status: 200, json: async () => ({ ok: true }) }; }, o.hub !== false);
  const sent: Sent[] = [];
  const net: NonNullable<AskDesk['fetch']> = async (url, init) => {
    const form = init.body instanceof FormData ? init.body : undefined;
    const body = typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : '';
    let json: Record<string, unknown> = {};
    try { json = JSON.parse(body) as Record<string, unknown>; } catch { /* not JSON */ }
    sent.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body, json, ...(form ? { form } : {}) });
    const r = o.reply?.(url, sent.length) ?? { status: 200, body: { ok: true } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  const secrets = memorySecrets();
  const deps = { ...s.deps, fetch: net, hub, env: o.env, secrets };
  return {
    ...s, deps, secrets, sent, toPerson, origin, tick: () => tick(deps),
    hook: (path: string, headers: Record<string, string>, body: string) => fetch(`${origin}/hooks/${path}`, { method: 'POST', headers, body }),
    audit: () => readAudit(auditFile(hubHome)).map((e) => [e.who, e.what, e.outcome] as const).filter(([, what]) => what === 'post answer').map(([who, , outcome]) => `${who} ${outcome}`),
    close: () => { server.closeAllConnections(); server.close(); s.store.close(); },
  };
}
