/** `onecrew company connector`: the tools the company connected, as one person sees them. */
import { existsSync } from 'node:fs';
import { employees, resolve, deciding, type Employee } from '../company/people.ts';
import { proveActor, SIGN_IN_OWNERS } from '../company/signin-rule.ts';
import { SECRET_ENV, type Fetch } from '../delivery/services.ts';
import { connect as connectDrive } from '../drive/cli.ts';
import { GoogleDrive } from '../drive/google.ts';
import { companyLayout } from '../drive/grants.ts';
import { readConfig } from '../drive/layout.ts';
import { parseFlags } from '../flags.ts';
import { appendAudit, readAudit } from '../hub/audit.ts';
import { dataHome } from '../paths.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';
import { add, auditOf, changes, items, places, read, type Connector, type Resource, type Use } from './connector.ts';
import { driveConnector } from './drive.ts';
import { SCOPES, slackConnector } from './slack.ts';
import { companyFile } from '../company/home.ts';

export const CONNECTOR_HELP = `onecrew company connector list   the tools that can be connected, and which are
onecrew company connector places <tool> --as <id>   the folders or channels that person may open, asked now
onecrew company connector items <tool> <place> --as <id>   what is in one
onecrew company connector read <tool> <item> --as <id>
onecrew company connector changes <tool> [--since 24h] --as <id>   what changed, in every place they may open
onecrew company connector add <tool> <place> "<text>" [--name <name>] --as <id> [--yes]   write there; without --yes it is only shown
onecrew company connector connect slack --secret-env <NAME> --as <id>   a company owner or system administrator allows it; then keep the token with onecrew social secret set <NAME>
onecrew company connector disconnect slack --as <id>
onecrew company connector audit   who read or wrote what, and what was refused`;

export interface ConnectorIO { out: (t: string) => void; home?: string; env?: NodeJS.ProcessEnv; fetch?: Fetch; secrets?: SecretStore; api?: GitHubApi; now?: number }

/** What the company allowed, by whom and when. The token is not here, only the name it is kept under. */
interface Allowed { secretEnv: string; by: string; at: string; team?: string }
const fileOf = (root: string): string => companyFile(root, '.onecrew', 'connectors.json');
const allowed = (root: string): Record<string, Allowed> => (existsSync(fileOf(root)) ? readRecord<{ tools?: Record<string, Allowed> }>(fileOf(root), {}).tools ?? {} : {});

export const slackAllowed = (root: string): Allowed | undefined => allowed(root).slack;
/** Allows the company's Slack under the name its token is kept by, or no longer when there is none. */
export function allowSlack(root: string, secretEnv: string | undefined, by: string, team?: string, now = Date.now()): void {
  const { slack: _, ...others } = allowed(root);
  writeJsonAtomic(fileOf(root), { version: 1, tools: secretEnv ? { ...others, slack: { secretEnv, by, at: new Date(now).toISOString(), ...(team ? { team } : {}) } } : others });
}

/** The connectors of this company. One nobody allowed is listed, and refuses before its tool is called. */
export function connectors(root: string, io: Omit<ConnectorIO, 'out'> = {}): Connector[] {
  const env = io.env ?? process.env, config = readConfig(root), drive = connectDrive(root, config, env), slack = allowed(root).slack;
  const token = slack && secretNamed(slack.secretEnv, env, () => io.secrets ?? secretStore(io.home ?? dataHome(), env));
  return [
    driveConnector(drive, companyLayout(root, config), config, drive instanceof GoogleDrive ? drive.account : ''),
    slackConnector(token, io.fetch ?? fetch, slack ? `its token ${slack.secretEnv} is missing (onecrew social secret set ${slack.secretEnv})` : 'a company owner allows it with onecrew company connector connect slack'),
  ];
}

/** `30m`, `24h` or `7d` before now, or a date. */
function sinceOf(text: string, now: number): number {
  const m = /^(\d+)(m|h|d)$/.exec(text);
  const t = m ? now - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'] : Date.parse(text);
  if (!Number.isFinite(t)) throw new Error(`'${text}': write 30m, 24h, 7d or a date`);
  return t;
}
const show = (r: Resource): string => `${r.id.padEnd(28)} ${r.changed ? `${r.changed.slice(0, 16)}  ` : ''}${r.name}`;

export async function connectorCommand(args: string[], root: string, io: ConnectorIO): Promise<number> {
  const { out } = io, now = io.now ?? Date.now();
  try {
    const f = parseFlags(args, ['yes', 'help']), [sub = 'list', tool = '', ...rest] = f.pos;
    if (f.has('help') || sub === 'help') { out(CONNECTOR_HELP); return 0; }
    const all = connectors(root, io);
    if (sub === 'list') {
      for (const c of all) { const s = c.status(); out(`${c.id.padEnd(8)} ${s.ready ? 'connected    ' : 'not connected'} ${s.says}`); }
      return 0;
    }
    if (sub === 'audit') {
      const trail = readAudit(auditOf(root, io.home));
      for (const e of trail.slice(-40)) out(`${e.at.slice(0, 16)} ${e.who.padEnd(14)} ${e.what.padEnd(14)} ${e.scope.padEnd(32)} ${e.outcome}${e.detail ? `: ${e.detail}` : ''}`);
      if (!trail.length) out('Nothing was read or written yet.');
      return 0;
    }
    const id = proveActor(root, f.one('as'), io.api ?? ghApi);
    if (!id) throw new Error('say who with --as <employee id>, or --as me');
    if (sub === 'connect' || sub === 'disconnect') {
      if (tool === 'drive') throw new Error('the company\'s Drive is connected with ONECREW_DRIVE_KEY and onecrew company drive setup');
      if (tool !== 'slack') throw new Error('only slack is connected this way');
      const who = deciding(root, id);
      const keep = (outcome: 'ok' | 'refused', detail: string): void => { appendAudit(auditOf(root, io.home), { who: who.employee.id, what: `${sub}ed`, scope: tool, outcome, from: 'this computer', detail }, now); };
      if (!(SIGN_IN_OWNERS as readonly string[]).includes(who.authority)) { keep('refused', who.authority); throw new Error(`refused: only ${SIGN_IN_OWNERS.join(' or ')} may ${sub} a tool; ${who.employee.id} is ${who.authority}`); }
      const name = f.one('secret-env') ?? '';
      if (sub === 'connect' && !SECRET_ENV.test(name)) throw new Error('--secret-env is the name the token is kept under, such as SLACK_READ_TOKEN, never the token');
      allowSlack(root, sub === 'connect' ? name : undefined, who.employee.id, undefined, now);
      keep('ok', sub === 'connect' ? name : '');
      out(sub === 'connect' ? `Slack is allowed by ${who.employee.id}. Its app needs only these bot scopes: ${SCOPES.join(', ')}. Keep the token with: onecrew social secret set ${name}` : 'Slack is not connected any more.');
      return 0;
    }
    const connector = all.find((c) => c.id === tool);
    if (!connector) { if (!['places', 'items', 'read', 'changes', 'add'].includes(sub)) { out(CONNECTOR_HELP); return 2; } throw new Error(`name a tool: ${all.map((c) => c.id).join(', ')}`); }
    const as: Employee | undefined = resolve(root, id)?.employee ?? employees(root).find((e) => e.id === id);
    if (!as) throw new Error(`${id} is not in the employee registry: onecrew company people list`);
    const u: Use = { root, connector, as, now, ...(io.home ? { home: io.home } : {}) };
    if (sub === 'places' || sub === 'items' || sub === 'changes') {
      const found = sub === 'places' ? await places(u) : sub === 'items' ? await items(u, rest[0] ?? '') : await changes(u, sinceOf(f.one('since') ?? '24h', now));
      for (const r of found) out(show(r));
      if (!found.length) out(sub === 'places' ? `${as.id} may open nothing there.` : 'Nothing here.');
      return 0;
    }
    if (sub === 'read') { out(await read(u, rest[0] ?? '')); return 0; }
    if (sub === 'add') {
      const [place = '', text = ''] = rest;
      if (!f.has('yes')) { out(`Would write to ${connector.label}, ${place}, as ${as.id}:\n\n${text}\n\nNothing was written. To write it, add --yes.`); return 0; }
      const r = await add(u, place, { text, ...(f.one('name') ? { name: f.one('name')! } : {}) });
      out(`Written: ${r.id}${r.url ? ` ${r.url}` : ''}`);
      return 0;
    }
    out(CONNECTOR_HELP);
    return 2;
  } catch (e) { out((e as Error).message); return 1; }
}
