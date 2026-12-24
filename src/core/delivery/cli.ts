/** `onecrew deliver ...`: delivery targets, rules, a test send and the delivery log. */
import { SEVERITIES, type Severity } from '../roles/store.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { pullAnswers } from './answers.ts';
import { deliveryDir, realSeams, send } from './send.ts';
import { BUILT, config, deliver, flush, MESSAGE_KINDS, PLANNED, readLog, saveConfig, waiting, type Message, type MessageKind, type Rule, type Seams, type TargetKind } from './router.ts';

export { deliveryDir, realSeams, send };

export const DELIVER_HELP = `onecrew deliver targets   the named targets and the rules that send to them
onecrew deliver target add <name> --kind <${BUILT.join('|')}> [--path <file in the workspace>] [--repo <owner/name>] [--hub <host>] [--to <addresses> --from <address> --smtp <host[:port]> [--user <account>]] [--chat <id|@channel>] [--to <+number> --phone-id <id> --template <name> --lang <code>] [--secret-env <VAR>]   named once, reused by every job and role; a github-issue target opens one issue per message in --repo, with your gh sign-in; a push target notifies your phones paired with the hub at --hub, through your hub session (onecrew hub signin --hub), with the title and the source only; a slack target posts to the incoming webhook whose address is in --secret-env; an email target signs in to --smtp (465 with TLS, any other port by STARTTLS) with the password in --secret-env; teams posts to the Teams workflow whose address is in --secret-env, discord to the Discord webhook whose address is, telegram as the bot whose token is to --chat, and whatsapp sends your approved --template to one number through Meta's Cloud API with the access token in --secret-env (Meta charges your account per message)
onecrew deliver target remove <name>   its rules go with it
onecrew deliver rule add --target <name> [--scope <scope>] [--min-severity <${SEVERITIES.join('|')}>] [--kind <${MESSAGE_KINDS.join('|')}>] [--source <role or job>] [--quiet HH:MM-HH:MM] [--digest hourly|daily]
onecrew deliver rule remove <n>
onecrew deliver test <target>   one test message, written to the delivery log
onecrew deliver log [--last <n>]   what was sent, held, retried, dropped or failed
onecrew deliver flush   send what is due now and close the issues whose Inbox item was answered; the schedule's tick does this every run
onecrew deliver answers   read /approve, /reject <reason>, /return <what to fix> and /done replies on the issues messages opened: each counts only from a GitHub account the employee registry knows; the tick does this too
Messages carry a title, the source and the Inbox item: never evidence or source code.${PLANNED.length ? ` ${PLANNED.join(', ')} targets are planned, not built.` : ''}`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const positional = (a: string[]): string[] => { const out: string[] = []; for (let i = 0; i < a.length; i++) { if (a[i]!.startsWith('--')) i++; else out.push(a[i]!); } return out; };
const isBuilt = (k: string): boolean => (BUILT as readonly string[]).includes(k);

function describe(r: Rule): string {
  const parts = [`to ${r.target}`];
  if (r.scope) parts.push(`in ${r.scope}`);
  if (r.minSeverity) parts.push(`${r.minSeverity} and above`);
  if (r.kinds?.length) parts.push(r.kinds.join(', '));
  if (r.source) parts.push(`from ${r.source}`);
  if (r.quiet) parts.push(`quiet ${r.quiet}`);
  if (r.digest && r.digest !== 'none') parts.push(`${r.digest} digest`);
  return parts.join(', ');
}

export function deliverCommand(args: string[], root: string, out: (t: string) => void, o: { home?: string; seams?: Seams; now?: number; api?: GitHubApi } = {}): number | Promise<number> {
  const [sub = 'targets', a, b] = positional(args);
  const dir = deliveryDir(root, o.home);
  const seams = o.seams ?? realSeams(root, o.home, o.api);
  try {
    const c = config(root);
    if (sub === 'targets') {
      if (!c.targets.length) out('no targets; add one with: onecrew deliver target add <name> --kind desktop');
      for (const t of c.targets) {
        const secret = t.secretEnv ? `  secret from the ${t.secretEnv} variable` : '';
        out(`${t.name}  ${t.kind}${t.path ? `  ${t.path}` : ''}${t.repo ? `  ${t.repo}` : ''}${t.hub ? `  your phones on ${t.hub}` : ''}${t.smtp ? `  to ${t.to} through ${t.smtp}` : ''}${t.chat ? `  to ${t.chat}` : ''}${t.template ? `  template ${t.template} (${t.lang}) to ${t.to}` : ''}${secret}${isBuilt(t.kind) ? '' : '  (not built yet)'}`);
        c.rules.forEach((r, i) => { if (r.target === t.name) out(`  rule ${i + 1}: ${describe(r)}`); });
      }
      const w = waiting(dir);
      if (w.length) out(`${w.length} waiting: ${w.map((x) => `${x.target} ${x.why} until ${new Date(x.due).toLocaleString()}`).join('; ')}`);
      return 0;
    }
    if (sub === 'target' && a === 'add') {
      const kind = flag(args, 'kind') as TargetKind | undefined;
      if (!b || !kind) { out(DELIVER_HELP); return 2; }
      const path = flag(args, 'path');
      const secretEnv = flag(args, 'secret-env');
      const repo = flag(args, 'repo');
      // The hub is kept as its host name alone: an address in the file would read as a secret (and the hub is https only).
      const given = flag(args, 'hub');
      let hub: string | undefined;
      try { hub = given ? new URL(/^https?:\/\//i.test(given) ? given : `https://${given}`).host : undefined; } catch { hub = given; }
      const mail = Object.fromEntries(([['to', 'to'], ['from', 'from'], ['smtp', 'smtp'], ['user', 'user'], ['chat', 'chat'], ['phoneId', 'phone-id'], ['template', 'template'], ['lang', 'lang']] as const).flatMap(([k, f]) => (flag(args, f) ? [[k, flag(args, f)!]] : [])));
      const next = { ...c, targets: [...c.targets, { name: b, kind, ...(path ? { path } : {}), ...(repo ? { repo } : {}), ...(hub ? { hub } : {}), ...mail, ...(secretEnv ? { secretEnv } : {}) }] };
      saveConfig(root, next);
      out(`target ${b} added${isBuilt(kind) ? '' : `; ${kind} does not send yet`}. Add a rule: onecrew deliver rule add --target ${b}`);
      return 0;
    }
    if (sub === 'target' && a === 'remove') {
      if (!b || !c.targets.some((t) => t.name === b)) { out(`no target ${b ?? ''}`); return 1; }
      saveConfig(root, { ...c, targets: c.targets.filter((t) => t.name !== b), rules: c.rules.filter((r) => r.target !== b) });
      out(`target ${b} and its rules removed`);
      return 0;
    }
    if (sub === 'rule' && a === 'add') {
      const target = flag(args, 'target');
      if (!target) { out(DELIVER_HELP); return 2; }
      const kinds = args.flatMap((x, i) => (x === '--kind' && args[i + 1] ? [args[i + 1] as MessageKind] : []));
      const get = (n: string): string | undefined => flag(args, n);
      const r: Rule = {
        target,
        ...(get('scope') ? { scope: get('scope')! } : {}),
        ...(get('min-severity') ? { minSeverity: get('min-severity') as Severity } : {}),
        ...(kinds.length ? { kinds } : {}),
        ...(get('source') ? { source: get('source')! } : {}),
        ...(get('quiet') ? { quiet: get('quiet')! } : {}),
        ...(get('digest') ? { digest: get('digest') as Rule['digest'] } : {}),
      };
      saveConfig(root, { ...c, rules: [...c.rules, r] });
      out(`rule ${c.rules.length + 1}: ${describe(r)}`);
      return 0;
    }
    if (sub === 'rule' && a === 'remove') {
      const n = Number(b);
      if (!Number.isInteger(n) || n < 1 || n > c.rules.length) { out(`no rule ${b ?? ''}`); return 1; }
      saveConfig(root, { ...c, rules: c.rules.filter((_, i) => i !== n - 1) });
      out(`rule ${n} removed`);
      return 0;
    }
    if (sub === 'test') {
      const t = c.targets.find((x) => x.name === a);
      if (!t) { out(`no target ${a ?? ''}`); return 1; }
      const now = o.now ?? Date.now();
      const m: Message = { key: `test:${now}`, source: 'deliver test', kind: 'briefing', severity: 'info', title: 'Test message from OneCrew OS', scopes: ['company'] };
      deliver(root, dir, m, seams, now, { version: 1, targets: [t], rules: [{ target: t.name }] });
      const last = readLog(dir).filter((e) => e.key === m.key).pop();
      out(last ? `${t.name}: ${last.outcome}${last.reason ? ` (${last.reason})` : ''}` : `${t.name}: nothing happened`);
      return last?.outcome === 'sent' ? 0 : 1;
    }
    if (sub === 'log') {
      const n = Number(flag(args, 'last') ?? 20);
      const all = readLog(dir).slice(-n);
      if (!all.length) out('nothing delivered yet');
      for (const e of all) out(`${new Date(e.at).toISOString()}  ${e.outcome.padEnd(7)} ${e.target.padEnd(14)} ${e.key}${e.attempt && e.attempt > 1 ? ` attempt ${e.attempt}` : ''}${e.reason ? `  ${e.reason}` : ''}`);
      return 0;
    }
    if (sub === 'flush') {
      const r = flush(root, dir, seams, o.now);
      out(`sent ${r.sent}, dropped ${r.dropped}, closed ${r.closed}, still waiting ${r.waiting}`);
      return 0;
    }
    if (sub === 'answers') {
      return pullAnswers(root, dir, o.api ?? ghApi, { ...(o.home ? { home: o.home } : {}), ...(o.now ? { now: o.now } : {}) }).then((r) => {
        out(`${r.read} issue${r.read === 1 ? '' : 's'} read: ${r.answered} answer${r.answered === 1 ? '' : 's'} taken, ${r.refused} not taken. onecrew deliver flush closes the answered ones.`);
        return 0;
      }, (e: Error) => { out(e.message); return 1; });
    }
    out(DELIVER_HELP);
    return 2;
  } catch (e) {
    out((e as Error).message);
    return 1;
  }
}
