/**
 * `onecrew doctor server` (#267, slice 1): on a shared server, what each person's onecrew stands on. For each account
 * it names the data root and whether it is theirs and private, who `gh` is signed in as, which coding agents are
 * signed in, the port range onecrew gives their projects, and how many workspaces they have.
 *
 * Nothing secret is read. A sign-in is judged by whether its file exists (as `agentpane/signed-in.ts` does), and the
 * GitHub login is the `user:` line of `gh`'s own hosts file; the token beside it is never read into the report.
 *
 * Run as a person, it reports that person. `--all`, run by the administrator, reports every login account on the
 * machine that has a onecrew data home; another account's folders are only readable as root.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { PANE_PROVIDERS } from './agentpane/adapters.ts';
import { signedIn } from './agentpane/signed-in.ts';
import { dataHome } from './paths.ts';
import { RANGE_ENV, rangeFrom } from './port-range.ts';
import { sharedServerProblems, validate } from './schedule/schedule.ts';
import { MAKE_SHARED, runnerName, sharedDir } from './shared-host.ts';
import { SLOTS_ENV, stepSlots } from './step-slots.ts';
import { businessRoot } from './knowledge/scope.ts';
import { currentPerson } from './tenancy.ts';
import { workspacesOf } from './workspace.ts';

export interface Account { name: string; uid: number; home: string; env?: NodeJS.ProcessEnv; /** Primary group id, from the passwd file. */ gid?: number }

/** A line of the group file: its members are the accounts listed there besides those whose primary group it is. */
export interface Group { name: string; gid: number; members: string[] }

/** A business repository a person's workspace uses, and who on this machine can read it. */
export interface BusinessReport { folder: string; group: string | null; readers: string[]; everyone: boolean }

export interface PersonReport {
  name: string;
  uid: number;
  dataRoot: string;
  dataRootState: 'private' | 'missing' | 'open to others' | 'owned by another account' | 'unreadable';
  github: string | null;
  /** How gh signs in: its own login, or a token in the environment, which on a shared server may not be theirs. */
  githubVia: 'gh' | 'token in the environment' | null;
  agents: { provider: string; signedIn: boolean }[];
  ports: string | null;
  workspaces: number;
  /** The runner their scheduled jobs answer to. */
  runner: string;
  /** onecrew's own files that hold a secret, and whether only their owner can read each. */
  secrets: { what: string; file: string; private: boolean }[];
  /** The business repositories their workspaces use: on a shared server it lives here, readable by its group only. */
  business: BusinessReport[];
  problems: string[];
}

export interface DoctorOptions {
  /** Who owns a path, and its mode. Replaceable so a test can stand in two accounts. */
  stat?: (p: string) => { uid: number; mode: number; gid?: number } | null;
  /** The machine's accounts and groups, to name who can read a business repository; read from /etc when not given. */
  people?: Account[];
  groups?: Group[];
  /** The shared folder when this is a shared server; found on the machine when not given. */
  shared?: string | null;
  host?: string;
}

const realStat = (p: string): { uid: number; mode: number; gid?: number } | null => {
  try { const s = statSync(p); return { uid: s.uid, mode: s.mode, gid: s.gid }; } catch { return null; }
};

/** The group file: name, id and listed members. It is readable by all. */
export function machineGroups(file = '/etc/group'): Group[] {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((line) => {
    const [name, , gid, members] = line.split(':');
    const id = Number(gid);
    return name && Number.isInteger(id) ? [{ name, gid: id, members: (members ?? '').split(',').map((m) => m.trim()).filter(Boolean) }] : [];
  });
}

/**
 * Who can read a business repository folder: its owner, and when its group may read, the group's members and the
 * accounts whose primary group it is. `everyone` when any account may read it.
 */
export function businessReaders(folder: string, st: { uid: number; mode: number; gid?: number }, people: Account[], groups: Group[]): BusinessReport {
  const owner = people.find((p) => p.uid === st.uid)?.name ?? `user id ${st.uid}`;
  const group = st.gid === undefined ? undefined : groups.find((g) => g.gid === st.gid);
  const readers = new Set([owner]);
  if (st.gid !== undefined && (st.mode & 0o050) === 0o050) {
    for (const m of group?.members ?? []) readers.add(m);
    for (const p of people) if (p.gid === st.gid) readers.add(p.name);
  }
  return { folder, group: group?.name ?? (st.gid === undefined ? null : `group id ${st.gid}`), readers: [...readers].sort(), everyone: (st.mode & 0o005) === 0o005 };
}

/** The login `gh` is signed in to github.com as, from the `user:` line of its hosts file; null when there is none. */
export function githubLogin(home: string, env: NodeJS.ProcessEnv = {}): string | null {
  const dir = env.GH_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'gh');
  let text: string;
  try { text = readFileSync(join(dir, 'hosts.yml'), 'utf8'); } catch { return null; }
  let inHost = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inHost = /^github\.com:\s*$/.test(line);
    else if (inHost) {
      const m = /^ {4}user:\s*["']?([A-Za-z0-9-]{1,39})["']?\s*$/.exec(line);
      if (m) return m[1]!;
    }
  }
  return null;
}

/**
 * The files onecrew itself writes that hold a secret: the licence's device secret, hub sign-in sessions, the hub's
 * phone push keys and each workspace daemon's token. Agent and GitHub sign-ins stay in those tools' own files.
 */
export function secretFiles(dataRoot: string): { what: string; file: string }[] {
  const list = (dir: string): string[] => { try { return readdirSync(dir).sort(); } catch { return []; } };
  const out = [
    { what: 'licence device secret', file: join(dataRoot, 'license', 'license.json') },
    { what: 'hub sign-in session', file: join(dataRoot, 'hub', 'my-session') },
    ...list(join(dataRoot, 'hub', 'remote')).filter((f) => f.endsWith('.session')).map((f) => ({ what: 'hub sign-in session', file: join(dataRoot, 'hub', 'remote', f) })),
    { what: 'hub sessions', file: join(dataRoot, 'hub', 'sessions.json') },
    { what: 'hub phone push keys', file: join(dataRoot, 'hub', 'push-keys.json') },
    ...list(join(dataRoot, 'workspaces')).map((w) => ({ what: 'daemon token', file: join(dataRoot, 'workspaces', w, 'daemon.json') })),
  ];
  return out.filter((x) => existsSync(x.file));
}

export function personReport(a: Account, o: DoctorOptions = {}): PersonReport {
  const stat = o.stat ?? realStat;
  const env = a.env ?? {};
  const dataRoot = resolve(env.ONECREW_HOME ?? join(env.XDG_STATE_HOME ?? join(a.home, '.local', 'state'), 'onecrew'));
  const problems: string[] = [];
  const st = stat(dataRoot);
  let dataRootState: PersonReport['dataRootState'];
  if (!existsSync(dataRoot)) dataRootState = 'missing';
  else if (!st) dataRootState = 'unreadable';
  else if (st.uid !== a.uid) dataRootState = 'owned by another account';
  else if ((st.mode & 0o077) !== 0) dataRootState = 'open to others';
  else dataRootState = 'private';
  if (dataRootState === 'owned by another account') problems.push(`${a.name}'s data root ${dataRoot} belongs to another account: unset ONECREW_HOME so each account uses its own`);
  if (dataRootState === 'open to others') problems.push(`${a.name}'s data root ${dataRoot} can be read by other accounts: chmod 700 ${dataRoot}`);
  if (dataRootState === 'unreadable') problems.push(`${a.name}'s data root ${dataRoot} cannot be read: run as root, or as ${a.name}`);

  const github = githubLogin(a.home, env);
  const tokenVar = ['GH_TOKEN', 'GITHUB_TOKEN'].find((k) => env[k]);
  const githubVia: PersonReport['githubVia'] = github ? 'gh' : tokenVar ? 'token in the environment' : null;
  if (!github && tokenVar) problems.push(`${a.name}'s GitHub access comes from ${tokenVar}, not their own gh sign-in; on a shared server make sure that token is theirs, or they run gh auth login --web as themselves`);
  else if (!github) problems.push(`${a.name} is not signed in to GitHub with gh: they run gh auth login --web as themselves`);
  const agents = PANE_PROVIDERS.map((provider) => ({ provider, signedIn: signedIn(provider, { home: a.home, env }) }));
  if (!agents.some((x) => x.signedIn)) problems.push(`${a.name} has no coding agent signed in: they sign in to one as themselves (claude, codex or gemini)`);

  let ports: string | null = null;
  try {
    const r = rangeFrom(env[RANGE_ENV], a.uid);
    ports = r ? `${r.start}-${r.end}` : null;
  } catch (err) {
    problems.push((err as Error).message);
  }
  const secrets = dataRootState === 'unreadable' ? [] : secretFiles(dataRoot).map((x) => {
    const m = stat(x.file);
    return { ...x, private: !!m && m.uid === a.uid && (m.mode & 0o077) === 0 };
  });
  for (const x of secrets) if (!x.private) problems.push(`${a.name}'s ${x.what} ${x.file} can be read by other accounts: chmod 600 ${x.file}`);

  const roots = dataRootState === 'private' ? workspacesOf(dataRoot, { uid: a.uid, name: a.name }) : [];
  const workspaces = roots.length;
  // On a shared server the business repository lives here, in a group developers are not in (owner, 2026-12-18).
  const folders = [...new Set(roots.map((r) => { try { return businessRoot(r, dataRoot); } catch { return undefined; } }).filter((x): x is string => !!x))].sort();
  const people = o.people ?? loginAccounts();
  const groups = o.groups ?? machineGroups();
  const business = folders.flatMap((f) => { const m = stat(f); return m ? [businessReaders(f, m, people, groups)] : []; });
  for (const b of business) if (b.everyone) problems.push(`${a.name}'s business repository ${b.folder} can be read by every account: as root run groupadd -f onecrew-business && chgrp -R onecrew-business ${b.folder} && chmod -R o-rwx ${b.folder}, then usermod -aG onecrew-business <name> for each person who may read it`);
  // Every person here serves the same schedule from the repository; a job that names nobody's runner runs for nobody.
  const shared = o.shared === undefined ? sharedDir() : o.shared;
  const host = o.host ?? hostname();
  const runner = runnerName(host, { uid: a.uid, name: a.name }, shared !== null);
  if (shared) {
    for (const root of roots) {
      let raw: unknown;
      try { raw = JSON.parse(readFileSync(join(root, '.onecrew', 'schedule.json'), 'utf8')); } catch { continue; }
      const v = validate(raw);
      if (v.ok) for (const p of sharedServerProblems(v.file, runner, runnerName(host, null, false))) problems.push(`${a.name}, ${basename(root)}: ${p}`);
    }
  }
  return { name: a.name, uid: a.uid, dataRoot, dataRootState, github, githubVia, agents, ports, workspaces, runner, secrets, business, problems };
}

/** Accounts a person can sign in to on this machine: uid 1000 and up, a real shell. The passwd file is readable by all. */
export function loginAccounts(passwd = '/etc/passwd'): Account[] {
  let text = '';
  try { text = readFileSync(passwd, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((line) => {
    const [name, , uid, gid, , home, shell] = line.split(':');
    const id = Number(uid);
    if (!name || !home || !Number.isInteger(id) || id < 1000 || id === 65534 || /nologin|false$/.test(shell ?? '')) return [];
    const g = Number(gid);
    return [{ name, uid: id, home, ...(Number.isInteger(g) ? { gid: g } : {}) }];
  });
}

/** Login accounts on this machine whose home holds a onecrew data home. */
export function serverAccounts(passwd = '/etc/passwd'): Account[] {
  return loginAccounts(passwd).filter((a) => existsSync(join(a.home, '.local', 'state', 'onecrew')));
}

/** What is wrong with the machine itself: several people can sign in, but nothing marks it as a shared server. */
export function machineProblems(shared: string | null, logins: number, env: NodeJS.ProcessEnv = process.env): string[] {
  if (shared) {
    try { stepSlots(env); return []; } catch (err) { return [`${(err as Error).message}, or unset it for half the processors`]; }
  }
  if (logins < 2) return [];
  return [`${logins} people can sign in to this machine, but it is not marked as a shared server, so each of them runs every scheduled job: as root run ${MAKE_SHARED}, then usermod -aG onecrew <name> for each person`];
}

/** How many heavy check steps run at once across everyone here. */
const slotsText = (): string => {
  try { const n = stepSlots(); return `${n} heavy check${n === 1 ? '' : 's'} at a time across everyone (${SLOTS_ENV})`; } catch { return `${SLOTS_ENV} is not valid`; }
};

export function renderReports(rs: PersonReport[], machine: string[] = [], shared: string | null = null): string[] {
  const out: string[] = [shared ? `shared server: yes (${shared}), ${slotsText()}` : 'shared server: no', ''];
  for (const r of rs) {
    out.push(`${r.name} (user id ${r.uid})`);
    out.push(`  data root   ${r.dataRoot}: ${r.dataRootState}`);
    out.push(`  GitHub      ${r.github ? `signed in as ${r.github}` : r.githubVia ? 'a token in the environment; login not checked' : 'not signed in'}`);
    const on = r.agents.filter((x) => x.signedIn).map((x) => x.provider);
    out.push(`  agents      ${on.length ? `${on.join(', ')} signed in` : 'none signed in'}`);
    out.push(`  ports       ${r.ports ?? `none set (${RANGE_ENV})`}`);
    out.push(`  workspaces  ${r.workspaces}`);
    out.push(`  runner      ${r.runner}`);
    const open = r.secrets.filter((x) => !x.private).length;
    for (const b of r.business) out.push(`  business    ${b.folder}: ${b.everyone ? 'every account can read it' : `readable by ${b.readers.join(', ')}${b.group ? ` (group ${b.group})` : ''}`}`);
    out.push(`  secrets     ${r.secrets.length ? `${r.secrets.length} file${r.secrets.length === 1 ? '' : 's'}, ${open ? `${open} readable by others` : 'all private'}` : 'none written by onecrew'}`);
  }
  const problems = [...machine, ...rs.flatMap((r) => r.problems)];
  out.push('', problems.length ? `${problems.length} to fix:` : 'nothing to fix.');
  for (const p of problems) out.push(`  - ${p}`);
  return out;
}

export const DOCTOR_SERVER_HELP = `onecrew doctor server [--all] [--json]   on a shared server: your data root, GitHub login, signed-in agents, port range, workspaces, the runner your scheduled jobs answer to, whether onecrew's secret files are private and who can read your business repository; --all reports every account (run as root)`;

/** `onecrew doctor server`. Exit 1 when something needs fixing, 2 on a usage error. */
export function serverDoctorCommand(args: string[], io: { out: (t: string) => void; json?: boolean }, o: DoctorOptions & { accounts?: Account[]; logins?: number } = {}): number {
  const unknown = args.filter((a) => !['--all', '--json'].includes(a));
  if (unknown.length) { io.out(`unknown option ${unknown[0]}. ${DOCTOR_SERVER_HELP}`); return 2; }
  let accounts = o.accounts;
  if (!accounts && args.includes('--all')) accounts = serverAccounts();
  if (!accounts) {
    const me = currentPerson();
    accounts = [{ name: me?.name ?? 'you', uid: me?.uid ?? -1, home: homedir(), env: { ...process.env, ONECREW_HOME: dataHome() } }];
  }
  if (!accounts.length) { io.out('no accounts on this machine have a onecrew data home yet.'); return 0; }
  const shared = o.shared === undefined ? sharedDir() : o.shared;
  const machine = machineProblems(shared, o.logins ?? loginAccounts().length);
  const reports = accounts.map((a) => personReport(a, { ...o, shared }));
  if (io.json || args.includes('--json')) io.out(JSON.stringify({ shared, machine, people: reports }, null, 2));
  else io.out(renderReports(reports, machine, shared).join('\n'));
  return machine.length || reports.some((r) => r.problems.length) ? 1 : 0;
}
