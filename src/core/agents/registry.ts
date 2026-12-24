/**
 * The public Agent Client Protocol registry, read as a catalogue. Nothing from it is ever run by reading it: install
 * shows the exact command first and records it only after a yes, pinned to the version shown.
 *
 * npm (`npx`) and Python (`uvx`) entries are recorded as commands. Binary entries are shown with their download
 * address and checksum, and installed by hand: onecrew does not download programs.
 */
import { request } from 'node:https';
import { addTool, findTool } from './tools.ts';

export const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const MAX_BYTES = 4 * 1024 * 1024;

export interface RegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  license?: string;
  repository?: string;
  distribution: {
    npx?: { package?: string; args?: string[]; env?: Record<string, string> };
    uvx?: { package?: string; args?: string[]; env?: Record<string, string> };
    binary?: Record<string, { archive?: string; cmd?: string; args?: string[]; sha256?: string }>;
  };
}

export type Fetcher = (url: string) => Promise<string>;

/** Plain node:https with the connection closed after: fetch's kept-alive sockets can crash Node on exit on Windows. */
export const httpFetch: Fetcher = (url) => new Promise((resolve, reject) => {
  const get = (target: string, redirects: number) => {
    const u = new URL(target);
    if (u.protocol !== 'https:') { reject(new Error('the registry address is not https')); return; }
    const req = request(u, { headers: { connection: 'close', accept: 'application/json' }, agent: false, timeout: 20_000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) { res.resume(); get(new URL(res.headers.location, u).href, redirects + 1); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`the registry answered HTTP ${res.statusCode}`)); return; }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { text += d; if (text.length > MAX_BYTES) { req.destroy(); reject(new Error('the registry answer is too large')); } });
      res.on('end', () => resolve(text));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('the registry did not answer in time')));
    req.on('error', reject);
    req.end();
  };
  get(url, 0);
});

const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, max);

export async function readRegistry(fetcher: Fetcher = httpFetch): Promise<RegistryAgent[]> {
  const data = JSON.parse(await fetcher(REGISTRY_URL)) as { agents?: unknown };
  if (!Array.isArray(data.agents)) throw new Error('the registry answer has no agent list');
  return (data.agents as RegistryAgent[])
    .filter((a) => a && typeof a.id === 'string' && /^[a-z0-9][a-z0-9._-]{0,39}$/.test(a.id) && a.distribution)
    .map((a) => ({ ...a, name: clean(a.name, 60), version: clean(a.version, 30), description: clean(a.description, 200) }));
}

export interface Plan {
  runner: 'npx' | 'uvx';
  /** Pinned to one version. */
  package: string;
  /** What onecrew records: the command and the arguments that start its ACP mode. */
  command: string;
  args: string[];
}

const PINNED_NPM = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d[0-9a-z.+-]*$/i;
const PINNED_PY = /^[a-z0-9._-]+(==|@)\d[0-9a-z.+-]*$/i;
const SAFE_ARG = /^[\w@%+=:,./-]*$/;

/** The command for an agent, or why onecrew will not record one. */
export function installPlan(a: RegistryAgent): Plan | { problem: string } {
  const d = a.distribution;
  const choice = d.npx?.package ? { runner: 'npx' as const, spec: d.npx } : d.uvx?.package ? { runner: 'uvx' as const, spec: d.uvx } : null;
  if (!choice) {
    const downloads = Object.entries(d.binary ?? {}).map(([platform, b]) => `  ${platform}: ${clean(b.archive, 300)}\n    sha256: ${b.sha256 ? clean(b.sha256, 64) : 'none published'}`);
    return { problem: `${a.name} ships as a program to download, which onecrew does not do. Download it, check its sha256, put it on your PATH and add it:\n  onecrew agent add ${a.id} --command <program> --acp "<its ACP arguments>"\n${downloads.join('\n')}` };
  }
  const pkg = choice.spec.package as string;
  if (!(choice.runner === 'npx' ? PINNED_NPM : PINNED_PY).test(pkg)) return { problem: `${a.name} is not pinned to a version (${clean(pkg, 80)}), so onecrew will not record it` };
  const extra = (choice.spec.args ?? []).map(String);
  const bad = extra.find((x) => !SAFE_ARG.test(x));
  if (bad !== undefined) return { problem: `${a.name} asks for an argument onecrew will not record: ${clean(bad, 60)}` };
  const args = choice.runner === 'npx' ? ['-y', pkg, ...extra] : [pkg, ...extra];
  return { runner: choice.runner, package: pkg, command: choice.runner, args };
}

export interface RegistryIO {
  out: (t: string) => void;
  /** Ask a yes or no question; null when nobody can answer. */
  ask: ((q: string) => Promise<string>) | null;
  fetcher?: Fetcher;
}

export async function registryCommand(words: string[], io: RegistryIO): Promise<number> {
  let agents: RegistryAgent[];
  try { agents = await readRegistry(io.fetcher); } catch (e) { io.out(`the registry could not be read: ${(e as Error).message}`); return 1; }
  const search = words.join(' ').toLowerCase();
  const hits = agents.filter((a) => !search || `${a.id} ${a.name} ${a.description}`.toLowerCase().includes(search));
  if (!hits.length) { io.out(`nothing in the registry matches '${search}'`); return 1; }
  for (const a of hits) {
    const how = a.distribution.npx ? 'npx' : a.distribution.uvx ? 'uvx' : 'download';
    io.out(`${a.id.padEnd(26)} ${a.version.padEnd(10)} ${how.padEnd(9)} ${a.description}`);
  }
  io.out('');
  io.out(`${hits.length} of ${agents.length}. Record one with: onecrew agent install <id>   (it shows the command first)`);
  return 0;
}

export async function installCommand(words: string[], yes: boolean, io: RegistryIO): Promise<number> {
  const [id] = words;
  if (!id) { io.out('usage: onecrew agent install <id> [--yes]    (ids: onecrew agent registry)'); return 2; }
  let agents: RegistryAgent[];
  try { agents = await readRegistry(io.fetcher); } catch (e) { io.out(`the registry could not be read: ${(e as Error).message}`); return 1; }
  const agent = agents.find((a) => a.id === id);
  if (!agent) { io.out(`the registry has no agent '${id}'`); return 2; }
  const plan = installPlan(agent);
  if ('problem' in plan) { io.out(plan.problem); return 1; }
  const own = findTool(agent.id);
  io.out(`${agent.name} ${agent.version}${agent.license ? ` (${clean(agent.license, 30)})` : ''}: ${agent.description}`);
  if (agent.repository) io.out(`source: ${clean(agent.repository, 120)}`);
  const envNames = Object.keys(agent.distribution.npx?.env ?? agent.distribution.uvx?.env ?? {});
  if (envNames.length) io.out(`it also lists environment variables, which onecrew does not set: ${clean(envNames.join(', '), 200)}`);
  io.out(`onecrew would record the command it runs each time you use it:\n  ${plan.command} ${plan.args.join(' ')}`);
  io.out(`${plan.runner} downloads ${plan.package} from its registry the first time. The registry publishes no signature or checksum for it.`);
  if (own?.own) io.out(`This replaces your own entry '${own.id}'.`);
  else if (own) io.out(`This replaces the built-in entry '${own.id}' for you until you remove it.`);
  if (!yes) {
    if (!io.ask) { io.out('nobody can answer here: run it in a terminal, or add --yes after reading the command'); return 1; }
    const answer = (await io.ask('Record it? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') { io.out('not recorded'); return 0; }
  }
  addTool({ id: agent.id, name: agent.name, command: plan.command, acp: plan.args, acpOnly: true, docs: agent.repository });
  io.out(`recorded ${agent.id}. Use it: onecrew agent task ${agent.id} "<what to do>"   remove: onecrew agent remove ${agent.id}`);
  return 0;
}
