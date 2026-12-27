/**
 * `onecrew agent turn <session>`: runs the waiting request of a session on its provider and records what comes back.
 * It runs as a background job of the daemon, so closing the screen does not end it.
 */
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { inspect, renderChanges, snapshot } from '../changes.ts';
import { chooseAccount } from '../agentops/accounts.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { classifierOf } from '../agentops/small.ts';
import { decideKind } from '../routing/kinds.ts';
import { FORBIDDEN, forbiddenProviders } from '../routing/policy.ts';
import { agentsArgs, subagentModels, subagentRan } from '../routing/subagents.ts';
import { routeTurn } from './route-turn.ts';
import { invocation, which } from '../agents/providers.ts';
import { ensureInstalled } from '../agents/ensure.ts';
import { findTool } from '../agents/tools.ts';
import { readLine, showEvent, turnCommand, type PaneEvent, type PaneProvider } from './adapters.ts';
import { handoverPacket, linkedSession, modeOf, offerLines, resultOf, type Handover } from './handover.ts';
import { clearAsk, PERMIT_TOOL, permitConfig, refusal } from './permit.ts';
import { fitOpencode } from './opencode.ts';
import { freeOffer, refusedFree, stoppedAtLimit } from './free.ts';
import { askedLines, PaneStore, type PaneSession } from './sessions.ts';
import { redact } from '../agentops/failures.ts';
import { resultHead, resultLines, RESULT, saidLines } from './transcript.ts';
import { ledgerOf } from './overview.ts';
import { contextFor } from './context.ts';
import { sessionPacket } from './packet.ts';
import type { Spawner } from '../agentops/providers.ts';
import { sessionKey, sessionRules } from './rules.ts';
import { onecrewEntry } from '../entry.ts';
import { dataHome } from '../paths.ts';
import { killTree } from '../runs/tree.ts';
import { RunRecorder } from '../runs/record.ts';
import { RunStore } from '../runs/store.ts';

const tookWords = (ms: number): string => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
const tokenWords = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export async function runTurn(root: string, id: string, out: (t: string) => void, env: NodeJS.ProcessEnv = process.env, store = new PaneStore(root), seams: { spawner?: Spawner; /** Given ahead of the request, as the packet of a task handed over is. */ preface?: string } = {}): Promise<number> {
  const session = store.list().find((s) => s.id === id);
  if (!session) { out(`no session ${id}`); return 2; }
  let request = store.take(id) ?? '';
  if (!request) { out(`nothing is waiting in ${id}`); return 2; }
  // A path inside the workspace is shown from the workspace, which is where the reader is.
  const here = (l: string) => l.split(`${resolve(root)}${sep}`).join('');
  const say = (lines: string[]) => { const shown = lines.map(here); store.say(id, shown); for (const l of shown) out(l); };
  // The screen shows a request the moment it is typed; one given another way is written here.
  const asked = askedLines(request);
  const already = store.transcript(id, request.split('\n').length).join('\n') === redact(asked[1]!);
  if (already) asked.forEach(out); else say(asked);
  // Only what the turn learned is written over the stored session: the person may change it while the reply runs.
  const keep = (change: Partial<PaneSession>) => { Object.assign(session, change); store.save({ ...(store.list().find((s) => s.id === id) ?? session), ...change }); };
  const accounts = new AgentOpsStore();
  const ops = { store: accounts, ledger: ledgerOf(accounts), ...(seams.spawner ? { spawner: seams.spawner } : {}) };
  const handOver = async (h: Handover): Promise<number> => {
    const made = h.packet ? { packet: h.packet } : await handoverPacket(store, id, h, ops);
    if ('refused' in made) { keep({ handover: undefined }); say([made.refused, '-- failed: not handed over']); return 1; }
    const child = linkedSession(store, session, h);
    keep({ handover: undefined });
    say([`-- handed to ${child.id} on ${h.to.provider}${h.to.model ? ` (${h.to.model})` : ''}: ${h.why}`]);
    accounts.audit({ action: 'hand-over', session: id, to: child.id, provider: h.to.provider, account: h.to.account, route: h.to.route, why: h.why }, Date.now());
    store.put(child.id, h.request);
    const code = await runTurn(root, child.id, () => undefined, env, store, { ...seams, preface: made.packet });
    const back = resultOf(store, child, code === 0);
    keep({ back: [session.back, back.text].filter(Boolean).join('\n\n').slice(-12_000), at: Date.now() });
    say([...back.lines, code === 0 ? '-- done' : '-- failed: the linked session did not finish']);
    return code;
  };
  // An answer to an offered hand-over; anything else typed instead takes the offer away.
  const offered = session.handover;
  let stay = false;
  if (offered) {
    if (offered.agreed || /^(y|yes)$/i.test(request.trim())) return handOver(offered);
    if (/^(n|no)$/i.test(request.trim())) { request = offered.request; stay = true; }
    keep({ handover: undefined });
  }
  const override = env[`ONECREW_AGENT_${session.provider.toUpperCase()}_COMMAND`];
  // Claude can ask during a reply; the others are allowed a tool and asked again.
  clearAsk(store, id);
  const permit = session.provider === 'claude' ? { config: permitConfig(store, id, onecrewEntry()), tool: PERMIT_TOOL } : undefined;
  // A program named by its full path is used as it is: looking it up by name would not find it.
  const known = override ? undefined : findTool(session.provider);
  const path = override && existsSync(override) ? override : await which(override ?? session.provider) ?? (known ? await ensureInstalled(known, (l) => say([l])) : null);
  if (!path) { say([`! ${session.provider} is not installed. See: onecrew agent`]); return 1; }
  const choice = chooseAccount(accounts, session.provider, session.account || 'auto', env);
  if (!choice.ok) { say([`! ${choice.problem}`]); return 1; }
  if (forbiddenProviders(root).includes(session.provider)) { say([`! ${session.provider} is not used: ${FORBIDDEN}`]); return 1; }
  const decided = await decideKind(request, session.kind ? { said: session.kind } : {}, classifierOf(ops, session.dir ?? root));
  const routed = routeTurn(session, decided, accounts, session.dir ?? root, Date.now());
  if (routed.elsewhere && !stay && !request.startsWith('/')) {
    const { account, model, effort, route } = routed.elsewhere;
    const offer: Handover = { request, why: `${decided.kind} work prefers ${route}`, to: { account: account.id, provider: account.provider as PaneProvider, ...(model ? { model } : {}), ...(effort ? { effort } : {}), route } };
    if (modeOf(session, accounts) === 'auto') return handOver(offer);
    const made = await handoverPacket(store, id, offer, ops);
    if ('refused' in made) say([made.refused.replace(/, or do the task here.*/, '; the task is done here instead')]);
    else {
      keep({ handover: { ...offer, packet: made.packet }, kind: session.kind });
      say(offerLines({ ...offer, packet: made.packet }));
      return 0;
    }
  }
  if (routed.notice) say([routed.notice]);
  // The trust filter holds for a free model chosen in the deck, as it does for one chosen for dispatch.
  const untrusted = session.provider === 'opencode' ? refusedFree(accounts, routed.model) : undefined;
  if (untrusted) { say([`! ${untrusted}`]); return 1; }
  const turn = turnCommand(session.provider, { resume: session.resume, edits: session.edits, allowed: session.allowed, model: routed.model, effort: routed.effort, permit });
  // Sub-agents with a model of their own get it in their definitions, for this turn.
  const subagents = subagentModels(session.provider, accounts.home, session.dir ?? root, accounts.catalog());
  turn.args.push(...agentsArgs(session.provider, subagents, session.dir ?? root, accounts.home, choice.env.CLAUDE_CONFIG_DIR));
  const inv = invocation(path, session.provider === 'opencode' ? fitOpencode(turn.args, path) : turn.args);
  // A program's own command is sent as it is, and does not name the session.
  const command = request.startsWith('/');
  // Every session is told the repository's shared context, and what changed in it since; a continuing one, the conversation it carries on.
  const shared = command ? null : contextFor(store, session);
  // The person's own rules come first and apart from the shared context: they are instructions, the context is information.
  const mine = command ? null : sessionRules(store.home, { session: sessionKey(store.root, session.id), repo: store.root, account: session.account || session.provider, agent: session.provider }, session.told);
  let carry = '';
  if (!command && session.from && !session.resume) {
    say([`-- reading ${session.from} to carry it on`]);
    const packet = await sessionPacket(store, session.from, { deps: ops, why: 'the person carrying it on here' });
    carry = packet?.text ?? '';
    if (packet && !packet.summary) say([`  no summary of ${session.from} could be written, so the last part of its conversation went along`]);
  }
  const context = [mine?.text, shared?.text, carry, seams.preface, session.back].filter(Boolean).join('\n\n');
  if (session.title === 'new session' && !command) session.title = request.split('\n')[0]!.slice(0, 48);
  const account = session.account || session.provider;
  const spentOn: Extract<PaneEvent, { kind: 'usage' }>[] = [];
  keep({ back: undefined, title: session.title, at: Date.now(), kind: undefined, kinds: [...(session.kinds ?? []), decided.kind].slice(-2), ...(session.model ? {} : { routed: { ...(routed.model ? { model: routed.model } : {}), ...(routed.effort && !session.effort ? { effort: routed.effort } : {}) } }), ...(shared ? { told: { ...shared.told, ...mine?.told } } : {}) });

  const runs = new RunStore(root, dataHome(env));
  const run = runs.create({ session: id, provider: session.provider, account, ...(routed.model ? { model: routed.model } : {}), dir: session.dir ?? root, request, decided, pid: process.pid, ...(mine?.sent.length ? { rules: mine.sent } : {}) });
  const { runToolCalls, warnPercent } = accounts.settings().budgets;
  const rec = new RunRecorder(runs, run.id, (t) => say([t]), { ...(runToolCalls === undefined ? {} : { toolCalls: runToolCalls }), ...(warnPercent === undefined ? {} : { warnPercent }), subagent: (name, model) => subagentRan(session.provider, name, subagents, session.activeModel ?? routed.model, model) });
  rec.start();
  // What the run changed is measured from where it starts. Not a git repository: there is nothing to diff, and the
  // run carries on without a change record rather than failing for a reason the person did not ask about.
  let base: ReturnType<typeof snapshot> | undefined;
  try { base = snapshot(resolve(root), { reason: request.split('\n')[0]!.slice(0, 120) }); } catch { base = undefined; }
  const began = Date.now();
  let failed = false;
  // What the program said went wrong, read at the end to tell a limit from any other failure.
  const trouble: string[] = [];
  const unknown = new Set<string>(), denied = new Set<string>();
  const code = await new Promise<number>((done) => {
    const child = spawn(inv.file, inv.args, { cwd: session.dir ?? root, env: { ...choice.env, ONECREW_AGENT: session.provider }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    rec.attach(child.pid);
    let held = '';
    // Text arriving in pieces is written a line at a time; the whole message that follows is then not written again.
    let partial = '';
    const testRuns = new Map<string, { command: string; sub?: boolean }>();
    let streamed = false;
    /** What was written last was the agent speaking: another message stands apart from it. */
    let spoke = false;
    /** The steps of this reply that have not ended, and how many were written, so what each gives back finds its own. */
    const going = new Map<string, { name: string; n: number; at: number; hidden: boolean }>(), seen = new Set<string>();
    let written = 0;
    let shownAt = 0;
    // The line being written is shown as it grows, a few times a second.
    const growing = () => { if (Date.now() - shownAt < 100) return; shownAt = Date.now(); store.draft(id, partial.split('\n').map(here).join('\n')); };
    const flush = () => { if (partial) { say(saidLines(partial)); partial = ''; spoke = true; } if (shownAt) { shownAt = 0; store.draft(id, ''); } };
    const take = (line: string) => {
      for (const e of readLine(session.provider, line)) {
        if (e.kind === 'delta') {
          if (!streamed && spoke) say(['']);
          streamed = true;
          const parts = (partial + e.text).split('\n');
          partial = parts.pop()!;
          if (parts.length) { say(saidLines(parts.join('\n'))); spoke = true; }
          growing();
          continue;
        }
        // A program that tells of a step when it starts and again when it ends has made one call.
        if (e.kind === 'tool' && e.id) { if (seen.has(e.id)) continue; seen.add(e.id); }
        rec.on(e);
        // The call past the limit ends the process at once, not at the next once-a-second look.
        if (rec.stopped) { killTree(child.pid!); failed = true; }
        if (e.kind === 'usage') { spentOn.push(e); continue; }
        if (e.kind === 'limits') { accounts.recordCapacity(account, { rate_limits: e.windows }, Date.now()); if (e.windows.five_hour) keep({ limit: e.windows.five_hour.used_percentage }); continue; }
        if (e.kind === 'context') { keep({ context: { ...session.context, ...(e.used ? { used: e.used } : {}), ...(e.window ? { window: e.window } : {}) } }); continue; }
        if (e.kind === 'step-id') { testRuns.set(e.id, { command: e.command, sub: e.sub }); continue; }
        if (e.kind === 'step-end') {
          const run = testRuns.get(e.id);
          if (run) { testRuns.delete(e.id); rec.test(run.command, e.ok); say([`${run.sub ? '    ' : ''}-- tests ${e.ok ? 'passed' : 'failed'}: ${run.command}`]); }
          continue;
        }
        flush();
        if (e.kind === 'text' && !e.sub && streamed) { streamed = false; continue; }
        if (e.kind === 'text' && !e.sub && spoke) say(['']);
        if (e.kind === 'tool-end') {
          const step = going.get(e.id);
          going.delete(e.id);
          if (step && !step.hidden) say([resultHead({ back: written - step.n + 1, ok: e.ok, ms: e.ms ?? Date.now() - step.at }), ...resultLines(step.name, e.ok, e.output).map((l) => `${RESULT} ${l}`)]);
          continue;
        }
        if (e.kind === 'session' && e.id) keep({ resume: e.id, ...(e.model ? { activeModel: e.model } : {}), ...(e.commands ? { commands: e.commands } : {}) });
        if (e.kind === 'error') { failed = true; trouble.push(e.text); }
        if (e.kind === 'unknown') unknown.add(e.type);
        const why = e.kind === 'denied' ? refusal(store.transcript(id), e.tool) : undefined;
        // One line for a tool, however many times it was refused.
        if (e.kind === 'denied') { if (!denied.has(e.tool)) say(why ? [why] : showEvent(e)); denied.add(e.tool); continue; }
        const lines = showEvent(e);
        if (e.kind === 'tool' && !e.sub) {
          if (lines.length) written++;
          if (e.id) going.set(e.id, { name: e.name, n: written, at: Date.now(), hidden: !lines.length });
        }
        if (lines.length) { say(lines); spoke = e.kind === 'text' && !e.sub; }
      }
    };
    child.stdout.on('data', (d: Buffer) => { held += d.toString(); const parts = held.split('\n'); held = parts.pop()!; parts.forEach(take); });
    child.stderr.on('data', (d: Buffer) => { trouble.push(d.toString()); say(d.toString().split('\n').filter((l) => l.trim()).map((l) => `  ${l.trimEnd()}`)); });
    // A run cancelled from outside (`onecrew runs cancel`) ends its process here, where the process is owned.
    const watch = setInterval(() => { if (rec.cancelled()) killTree(child.pid!); }, 1000);
    child.on('close', () => clearInterval(watch));
    child.on('error', (err) => { say([`! could not run ${session.provider}: ${err.message}`]); done(1); });
    child.on('close', (c) => { if (held) take(held); flush(); done(c ?? 1); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(context ? `${context}\n\n## Request\n${request}` : request);
  });
  clearAsk(store, id);
  rec.end(code === 0 && !failed);
  // What the run changed, kept with the run: the record carries the counts, the run's folder holds the detail and the
  // patch, and the session sees the totals with anything that needs a person's eye.
  if (base) {
    try {
      const set = inspect(resolve(root), base);
      if (set.totals.files) {
        writeFileSync(join(runs.dir, run.id, 'changes.json'), JSON.stringify(set, null, 2) + '\n');
        runs.patch(run.id, { changes: set.totals });
        const lines = renderChanges(set);
        const flags = lines.filter((l) => l.includes('OUTSIDE SCOPE') || l.includes('ON TOP OF YOUR CHANGES') || l.startsWith('Your uncommitted changes are gone')).slice(0, 3);
        say([`changes: ${lines[0]}`, ...flags, `  detail: onecrew runs changes ${run.id}`]);
      }
    } catch { /* the repository moved under the run; the run itself already finished */ }
  }
  // Every turn is counted and audited, so the overview can say what each account was used for.
  const ok = code === 0 && !failed;
  const now = Date.now();
  const total = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite') => spentOn.reduce((n, u) => n + u[k], 0);
  const cost = spentOn.some((u) => u.costUsd !== undefined) ? spentOn.reduce((n, u) => n + (u.costUsd ?? 0), 0) : undefined;
  try {
    const stored = store.list().find((s) => s.id === id) ?? session;
    const model = stored.activeModel ?? stored.model ?? 'default';
    if (spentOn.length) await ledgerOf(accounts).append([{ id: `pane:${account}:${id}:${now}`, ts: now, provider: session.provider, model, account, project: basename(resolve(root)), phase: 'session', session: id, inputTokens: total('input'), outputTokens: total('output'), cacheReadTokens: total('cacheRead'), cacheWriteTokens: total('cacheWrite'), ...(cost === undefined ? {} : { costUsd: cost }), costKind: cost === undefined ? 'unknown' : 'estimated', source: 'run' }]);
    accounts.audit({ action: 'agent turn', account, provider: session.provider, project: basename(resolve(root)), session: id, edits: session.edits, outcome: ok ? 'done' : 'failed' }, now);
  } catch (err) {
    say([`! this turn could not be recorded: ${(err as Error).message}`]);
  }
  // Said, so a provider that changes its output is noticed rather than silently half shown.
  if (unknown.size) say([`  (output onecrew does not read yet: ${[...unknown].join(', ')})`]);
  const all = total('input') + total('output') + total('cacheRead') + total('cacheWrite');
  if (all) say([`-- took ${tookWords(now - began)} · ${tokenWords(all)} tokens${cost ? ` · ${cost < 0.01 ? 'under $0.01' : `$${cost.toFixed(2)}`}` : ''}`]);
  say([code === 0 && !failed ? '-- done' : `-- failed (exit ${code})`]);
  // A session at its account's limit is offered a free model; it does not move on its own.
  if (!ok && session.provider !== 'opencode' && stoppedAtLimit(trouble.join('\n'), now)) say([freeOffer(account)]);
  return code === 0 && !failed ? 0 : 1;
}

/** Runs the waiting request, then what the person typed while it was answered; a reply that failed or asks something ends it. */
export async function runTurns(root: string, id: string, out: (t: string) => void, env: NodeJS.ProcessEnv = process.env, store = new PaneStore(root), turn: typeof runTurn = runTurn): Promise<number> {
  for (;;) {
    const code = await turn(root, id, out, env, store);
    if (code !== 0 || store.list().find((s) => s.id === id)?.handover) return code;
    const next = store.unwait(id);
    if (!next.length) return code;
    store.put(id, next.join('\n\n'));
  }
}
