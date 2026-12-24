import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { RUN_GROUPS } from '../runs/api.ts';
import { RunStore } from '../runs/store.ts';
import { lastCheck } from '../work/brief.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { appendAudit, auditFile, auditOutcome, phoneAuditFile, readAudit, verifyAudit } from './audit.ts';
import { buildReport, originRepo, writeReport, workspaceName, type HubReport } from './report.ts';
import { viewFor } from './view.ts';
import { checkSession, createSession, endSession, endSessionsOf, liveSessions, sessionsFile } from './sessions.ts';
import { employeeFor, hubSettings, setClientId, startDeviceFlow, waitForToken, httpFetch, type Http, type Sleep } from './signin.ts';
import { hubOrigin, pairCode, pairedPhones, pendingChanges, pendingDecisions, remoteSignin, remoteSignout, revokePhone, sendInbox, sendReport, settleChangeOnHub, settleOnHub } from './client.ts';
import { applyDecisions } from './decisions.ts';
import { applyChanges } from './changes.ts';
import { buildInboxSummary } from './inbox.ts';
import { isLoopback, listenerProblems, reloadCertificate, serveHub } from './server.ts';
import { serviceUnit } from './service.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { proveActor } from '../company/signin-rule.ts';

export const HUB_HELP = `onecrew hub report [--to <folder>] [--reporter <name>]   this workspace's summary for the company hub: project names, run counts and states, the last check; never code, paths, requests or secrets. Without --to it only shows what would be sent
onecrew hub signin   on the hub, sign in with GitHub: open the address shown, type the code, approve. Only an active employee gets a session (8 hours, 30 minutes idle)
onecrew hub signout   end your session on the hub
onecrew hub view <folder> [--as <your id>]   on the hub, every workspace report in the folder that your scopes cover, and totals only for the rest; as the signed-in person, or --as before sign-in is set up; recorded in the audit trail
onecrew hub sessions [--end <employee id>]   live hub sessions; ending someone's sessions takes a company owner or system administrator who is signed in
onecrew hub client-id <id> --as <your id>   the GitHub OAuth app (device flow on) people sign in through; the id is not a secret
onecrew hub audit [--phone] [--verify]   the hub's audit trail, newest last; --phone reads this computer's own trail of what it did for your phone (pairing codes, revocations, answers and changes carried out); --verify checks that no entry was removed or changed
onecrew hub serve <folder> --origin https://<address> --cert <file> --key <file> [--host <addr>] [--port <n>]   run the hub's TLS listener for browsers and reporting machines; refuses to start without a certificate and key outside the repository, an active company owner and a sign-in app; listens on 127.0.0.1 unless --host says otherwise
onecrew hub service <folder> --user <account> --origin https://<address> --cert <file> --key <file> [--host <addr>] [--port <n>]   print a systemd unit that runs the hub on a Linux server as that account, on 0.0.0.0:443 unless told otherwise; nothing is installed. Reloading the service loads a renewed certificate
onecrew hub signin --hub https://<address>   on a reporting machine, sign in to the hub through GitHub; onecrew hub signout --hub <address> ends it
onecrew hub report --to https://<address> [--no-inbox]   send this workspace's summary through your hub session; the hub files it under you and refuses a repository outside your scopes. Your Inbox summary goes with it, kept on the hub for you alone (titles, roles, states and where approving would write; never evidence, code or secrets), and answers you gave on your phone are applied first, as you, only to items unchanged since; --no-inbox leaves out both
onecrew hub pair --hub https://<address>   a code to pair your phone with the hub: type it on the phone within 5 minutes; it works once. A paired phone reads your Inbox only, for 30 days at most
onecrew hub devices --hub https://<address> [--revoke <id>]   your paired phones; --revoke ends one at once
The folder holds the workspace reports on the hub; machines without a hub address can still write to a folder every machine reaches (a shared drive).`;

/** Where this person's own hub session id is kept on the hub, readable only by them. */
export const mySessionFile = (home: string): string => join(home, 'hub', 'my-session');
const mySession = (home: string): string | undefined => (existsSync(mySessionFile(home)) ? readFileSync(mySessionFile(home), 'utf8').trim() : undefined);

export interface HubDeps { http?: Http; sleep?: Sleep; /** GitHub for approving answers from the phone; the person's own sign-in when not given. */ api?: GitHubApi }

const BOOLEAN_FLAGS = new Set(['--verify', '--no-inbox', '--phone']);
const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const positional = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) { if (!BOOLEAN_FLAGS.has(a[i]!)) i++; } else out.push(a[i]!); } return out; };
const defaultReporter = (): string => hostname().split('.')[0]!.replace(/[^\w.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'computer';
const groups = (g: Record<string, number>): string => RUN_GROUPS.filter((k) => g[k]).map((k) => `${k} ${g[k]}`).join(', ') || 'no runs';

export function reportFor(root: string, reporter: string, home: string = dataHome()): HubReport {
  const repo = originRepo(root);
  return buildReport({
    reporter,
    workspace: workspaceName(root),
    ...(repo ? { repo } : {}),
    projects: discoverProjects(root, loadConfig(workspacePaths(root, home).config)).map((p) => ({ name: p.name, kind: p.kind })),
    runs: new RunStore(root, home).list(),
    check: lastCheck(root),
  });
}

export function hubCommand(args: string[], root: string, out: (t: string) => void, home: string = dataHome(), deps: HubDeps = {}): number | Promise<number> {
  const [sub, ...pos] = positional(args);
  try {
    if (sub === 'report') {
      const r = reportFor(root, flag(args, 'reporter') ?? defaultReporter(), home);
      const to = flag(args, 'to');
      if (!to) { out(JSON.stringify(r, null, 2)); out('Nothing was written. --to <folder> sends it.'); return 0; }
      if (/^https?:\/\//i.test(to)) {
        const origin = hubOrigin(to);
        const withInbox = !args.includes('--no-inbox');
        return (async () => {
          try {
            const x = await sendReport(origin, r, home, deps.http);
            out(`Sent to ${origin}: filed as ${x.filed} under ${x.scope}, ${r.projects.length} project(s), ${r.runs.total} run(s).`);
          } catch (e) { out((e as Error).message); return 1; }
          if (!withInbox) return 0;
          let failed = false;
          // Answers given on the phone first (#261, stage 3), as the person who gave them, only on unchanged items;
          // then the Inbox summary, so the phone sees the result.
          try {
            const p = await pendingDecisions(origin, home, r.workspace, deps.http);
            const done = await applyDecisions({ root, home }, p.who, p.decisions, deps.api ? { api: deps.api } : {});
            for (const d of done) {
              // Recorded here before the hub is told, so the computer's own trail has it even if the hub is out of reach.
              const asked = p.decisions.find((x) => x.id === d.id);
              appendAudit(phoneAuditFile(home), { who: p.who, what: 'phone answer', scope: r.workspace, outcome: auditOutcome(d.outcome), from: `${origin} ${asked?.from ?? 'phone'}`, detail: `${d.id}: ${asked?.action ?? '?'} ${d.item}: ${d.outcome}, ${d.detail}` });
              await settleOnHub(origin, home, d.id, d.outcome, d.detail, deps.http);
              out(`From your phone: ${d.item} ${d.outcome}: ${d.detail}.`);
            }
          } catch (e) { out(`Answers from your phone were not applied: ${(e as Error).message}`); failed = true; }
          // Role and automation changes from the phone (stage 4), made only where the role or job still stands as the phone saw it.
          try {
            const { who, changes } = await pendingChanges(origin, home, r.workspace, deps.http);
            for (const c of applyChanges({ root, home }, changes)) {
              const asked = changes.find((x) => x.id === c.id);
              appendAudit(phoneAuditFile(home), { who, what: 'phone change', scope: r.workspace, outcome: auditOutcome(c.outcome), from: `${origin} ${asked?.from ?? 'phone'}`, detail: `${c.id}: ${asked?.action ?? '?'} ${c.target}${asked?.at ? ` ${asked.at}` : ''}: ${c.outcome}, ${c.detail}` });
              await settleChangeOnHub(origin, home, c.id, c.outcome, c.detail, deps.http);
              out(`From your phone: ${c.target} ${c.outcome}: ${c.detail}`);
            }
          } catch (e) { out(`Changes from your phone were not made: ${(e as Error).message}`); failed = true; }
          // The Inbox summary goes to the hub for this person alone (#261): titles and states, never evidence or code.
          try {
            const i = await sendInbox(origin, buildInboxSummary({ root, home }, r.workspace, Date.now(), r.repo), home, deps.http);
            out(`Your Inbox summary for ${i.kept} is on the hub for you alone: ${i.items} item(s). --no-inbox leaves it out.`);
            return failed ? 1 : 0;
          } catch (e) { out(`The Inbox summary was not sent: ${(e as Error).message}`); return 1; }
        })();
      }
      const file = writeReport(resolve(root, to), r);
      out(`Wrote ${file}: ${r.projects.length} project(s), ${r.runs.total} run(s) (${groups(r.runs.groups)})${r.repo ? `, repository ${r.repo}` : ', no GitHub origin, so the hub files it under the company'}.`);
      return 0;
    }
    if (sub === 'signin') {
      const hub = flag(args, 'hub');
      if (hub) return remoteSignin(hub, home, out, deps.http, deps.sleep).then((who) => { out(`Signed in to ${hubOrigin(hub)} as ${who} for up to 8 hours.`); return 0; }, (e: Error) => { out(e.message); return 1; });
      return signin(root, out, home, deps);
    }
    if (sub === 'pair' || sub === 'devices') {
      const hub = flag(args, 'hub');
      if (!hub) { out(`onecrew hub ${sub} --hub https://<address>`); return 2; }
      const origin = hubOrigin(hub);
      const fail = (e: Error): number => { out(e.message); return 1; };
      const local = (what: string, outcome: 'ok' | 'refused' | 'failed', detail: string): void => { appendAudit(phoneAuditFile(home), { who: 'this computer', what, scope: origin, outcome, detail }); };
      const failAs = (what: string) => (e: Error): number => { local(what, 'failed', e.message.slice(0, 120)); return fail(e); };
      if (sub === 'pair') return pairCode(origin, home, deps.http).then((p) => { local('pairing code', 'ok', `valid ${Math.round(p.expiresIn / 60)} minutes`); out(`On your phone, open ${origin}/pair and type ${p.code} within ${Math.round(p.expiresIn / 60)} minutes. It works once. The phone can then read your Inbox for 30 days at most; onecrew hub devices --hub ${origin} lists it and --revoke ends it.`); return 0; }, failAs('pairing code'));
      const revoke = flag(args, 'revoke');
      if (revoke) return revokePhone(origin, home, revoke, deps.http).then((id) => { local('phone revoked', 'ok', id); out(`Revoked ${id}. That phone can no longer reach the hub.`); return 0; }, failAs('phone revoked'));
      return pairedPhones(origin, home, deps.http).then((list) => {
        if (!list.length) { out('No paired phones.'); return 0; }
        for (const d of list) out(`${d.id}  ${d.name}  paired ${new Date(d.created).toISOString().slice(0, 16).replace('T', ' ')} UTC, last used ${new Date(d.seen).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
        return 0;
      }, fail);
    }
    if (sub === 'serve') return serve(root, pos[0], args, out, home, deps);
    if (sub === 'service') {
      const folder = pos[0];
      const user = flag(args, 'user');
      if (!folder || !user) { out(HUB_HELP); return 2; }
      const opts = { root, host: flag(args, 'host') ?? '0.0.0.0', port: Number(flag(args, 'port') ?? 443), cert: flag(args, 'cert') ?? '', key: flag(args, 'key') ?? '', origin: flag(args, 'origin') ?? '' };
      const problems = listenerProblems(opts);
      if (problems.length) { out(`Fix these first; the service would refuse to start:\n- ${problems.join('\n- ')}`); return 1; }
      out(serviceUnit({ ...opts, folder: resolve(root, folder), home, user }));
      return 0;
    }
    if (sub === 'signout') {
      const hub = flag(args, 'hub');
      if (hub) return remoteSignout(hub, home, deps.http).then((had) => { out(had ? `Signed out of ${hubOrigin(hub)}.` : `You are not signed in to ${hubOrigin(hub)}.`); return 0; });
      const id = mySession(home);
      if (!id) { out('You are not signed in to the hub.'); return 0; }
      endSession(sessionsFile(home), id); rmSync(mySessionFile(home), { force: true });
      out('Signed out of the hub.');
      return 0;
    }
    if (sub === 'client-id') {
      const id = pos[0];
      if (!id) { const s = hubSettings(root); out(s.githubClientId ? `The hub signs people in through the GitHub app ${s.githubClientId}.` : 'No sign-in app yet. Register a GitHub OAuth app with device flow turned on, then: onecrew hub client-id <id> --as <your id>'); return 0; }
      const by = proveActor(root, flag(args, 'as'), deps.api ?? ghApi);
      setClientId(root, id, by);
      appendAudit(auditFile(home), { who: by ?? 'setup', what: 'hub setting', scope: 'company', outcome: 'ok', detail: 'sign-in app changed' });
      out(`The hub signs people in through the GitHub app ${id}.`);
      return 0;
    }
    if (sub === 'sessions') {
      const file = sessionsFile(home);
      const end = flag(args, 'end');
      if (end) {
        const me = checkSession(file, root, mySession(home));
        if (!me) { out('refused: sign in to the hub first (onecrew hub signin)'); return 1; }
        if (me.authority !== 'company_owner' && me.authority !== 'system_administrator') {
          appendAudit(auditFile(home), { who: me.employee.id, what: 'end sessions', scope: 'company', outcome: 'refused', detail: end });
          out('refused: ending someone else\'s sessions takes a company owner or system administrator'); return 1;
        }
        const n = endSessionsOf(file, end);
        appendAudit(auditFile(home), { who: me.employee.id, what: 'end sessions', scope: 'company', outcome: 'ok', detail: `${end}: ${n}` });
        out(`Ended ${n} session(s) of ${end}.`);
        return 0;
      }
      const all = liveSessions(file);
      for (const x of all) out(`${x.employee.padEnd(16)} since ${new Date(x.created).toISOString().slice(0, 16)}  last seen ${new Date(x.seen).toISOString().slice(11, 16)}`);
      if (!all.length) out('No live hub sessions.');
      return 0;
    }
    if (sub === 'view') {
      const folder = pos[0];
      if (!folder) { out(HUB_HELP); return 2; }
      const session = mySession(home);
      const signedIn = session ? checkSession(sessionsFile(home), root, session) : undefined;
      if (session && !signedIn) { rmSync(mySessionFile(home), { force: true }); out('Your hub session ended; sign in again with onecrew hub signin.'); return 1; }
      if (hubSettings(root).githubClientId && !signedIn) {
        appendAudit(auditFile(home), { who: flag(args, 'as') ?? 'unknown', what: 'hub view', scope: 'company', outcome: 'refused', detail: 'not signed in' });
        out('refused: this hub signs people in with GitHub; run onecrew hub signin first'); return 1;
      }
      let who: string | undefined;
      try { who = signedIn?.employee.id ?? proveActor(root, flag(args, 'as'), deps.api ?? ghApi); } catch (e) {
        appendAudit(auditFile(home), { who: flag(args, 'as') ?? 'unknown', what: 'hub view', scope: 'company', outcome: 'refused', detail: 'sign-in required' });
        out((e as Error).message); return 1;
      }
      if (!who) { out(HUB_HELP); return 2; }
      const file = auditFile(home);
      let v;
      try { v = viewFor(root, resolve(root, folder), who); } catch (e) {
        appendAudit(file, { who, what: 'hub view', scope: 'company', outcome: 'refused', detail: (e as Error).message });
        throw e;
      }
      appendAudit(file, { who: v.who, what: 'hub view', scope: v.reach === 'all' ? 'company' : v.reach.join(' ') || 'none', outcome: 'ok', detail: `${v.records.length} record(s)` });
      out(`${v.who} sees ${v.reach === 'all' ? 'every scope' : v.reach.length ? v.reach.join(', ') : 'no scope yet'}.`);
      for (const p of v.records) {
        const r = p.report;
        out(`${p.scope.padEnd(24)} ${r.workspace} on ${r.reporter}${r.repo ? ` (${r.repo})` : ''}: ${r.projects.length} project(s), ${groups(r.runs.groups)}${r.check ? `, last check ${r.check.ok ? 'passed' : `failed ${r.check.failed}`}` : ''}${p.stale ? `   STALE since ${r.at.slice(0, 10)}` : ''}`);
      }
      if (!v.records.length) out('No workspace report in your scopes yet.');
      if (v.others.workspaces) out(`Elsewhere in the company: ${v.others.workspaces} workspace(s), ${groups(v.others.runs)}.`);
      for (const f of v.refused) out(`Not read: ${f.file}: ${f.why}.`);
      return 0;
    }
    if (sub === 'audit') {
      // --phone reads this computer's own trail of what it did for your phone; without it, the hub's trail.
      const file = args.includes('--phone') ? phoneAuditFile(home) : auditFile(home);
      if (args.includes('--verify')) {
        const c = verifyAudit(file);
        out(c.ok ? `The audit trail is whole: ${c.entries} entr${c.entries === 1 ? 'y' : 'ies'}.` : `The audit trail is broken: ${c.problem}.`);
        return c.ok ? 0 : 1;
      }
      const all = readAudit(file);
      for (const e of all.slice(-20)) out(`${e.at}  ${e.who.padEnd(16)} ${e.what.padEnd(12)} ${e.outcome.padEnd(8)} ${e.scope}${e.detail ? `  ${e.detail}` : ''}`);
      if (!all.length) out('The audit trail is empty.');
      return 0;
    }
    out(HUB_HELP);
    return sub ? 2 : 0;
  } catch (e) { out((e as Error).message); return 1; }
}

async function signin(root: string, out: (t: string) => void, home: string, deps: HubDeps): Promise<number> {
  const clientId = hubSettings(root).githubClientId;
  if (!clientId) { out('No sign-in app yet. Register a GitHub OAuth app with device flow turned on, then: onecrew hub client-id <id> --as <your id>'); return 1; }
  const http = deps.http ?? httpFetch;
  try {
    const code = await startDeviceFlow(clientId, http);
    out(`Open ${code.verificationUri} and type ${code.userCode}. Waiting for you to approve...`);
    const token = await waitForToken(clientId, code, http, deps.sleep);
    const who = await employeeFor(root, token, http);
    const id = createSession(sessionsFile(home), who, Date.now(), 'terminal');
    mkdirSync(dirname(mySessionFile(home)), { recursive: true });
    writeFileSync(mySessionFile(home), id, { mode: 0o600 });
    appendAudit(auditFile(home), { who: who.employee.id, what: 'sign-in', scope: 'company', outcome: 'ok', from: 'terminal', detail: `GitHub ${who.login}` });
    out(`Signed in to the hub as ${who.employee.id} (GitHub ${who.login}) for up to 8 hours.`);
    return 0;
  } catch (e) {
    appendAudit(auditFile(home), { who: 'unknown', what: 'sign-in', scope: 'company', outcome: 'refused', from: 'terminal', detail: (e as Error).message });
    out((e as Error).message);
    return 1;
  }
}

async function serve(root: string, folder: string | undefined, args: string[], out: (t: string) => void, home: string, deps: HubDeps): Promise<number> {
  if (!folder) { out(HUB_HELP); return 2; }
  const opts = { root, host: flag(args, 'host') ?? '127.0.0.1', port: Number(flag(args, 'port') ?? 8443), cert: flag(args, 'cert') ?? '', key: flag(args, 'key') ?? '', origin: flag(args, 'origin') ?? '' };
  const problems = listenerProblems(opts);
  if (problems.length) { out(`Refused to start the hub:\n- ${problems.join('\n- ')}`); return 1; }
  const server = await serveHub({ ...opts, folder: resolve(root, folder), home, ...(deps.http ? { http: deps.http } : {}) });
  appendAudit(auditFile(home), { who: 'hub', what: 'listener started', scope: 'company', outcome: 'ok', detail: `${opts.host}:${opts.port} as ${new URL(opts.origin).origin}` });
  out(`The hub listens on ${opts.host}:${opts.port} (TLS) and answers as ${new URL(opts.origin).origin}.${isLoopback(opts.host) ? ' Only this computer can reach it; --host opens it to the network.' : ''} Ctrl+C stops it.`);
  const reload = (): void => {
    const p = reloadCertificate(server, opts);
    appendAudit(auditFile(home), { who: 'hub', what: 'certificate reload', scope: 'company', outcome: p.length ? 'refused' : 'ok', ...(p.length ? { detail: p.join('; ') } : {}) });
    out(p.length ? `Kept the old certificate:\n- ${p.join('\n- ')}` : 'Loaded the renewed certificate.');
  };
  if (process.platform !== 'win32') process.on('SIGHUP', reload);
  return new Promise((ok) => {
    const stop = (): void => { process.off('SIGHUP', reload); server.close(() => { appendAudit(auditFile(home), { who: 'hub', what: 'listener stopped', scope: 'company', outcome: 'ok' }); ok(0); }); server.closeAllConnections(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
