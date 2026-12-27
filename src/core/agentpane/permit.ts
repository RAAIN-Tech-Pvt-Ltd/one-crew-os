/**
 * Asking the person while a reply is running. The program is given this small tool server (the Model Context Protocol
 * over standard input and output) and calls it whenever a tool needs permission. The question appears in the session,
 * and the answer typed in the Agents tab goes back to the same reply. No answer is a refusal.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { redact } from '../agentops/failures.ts';
import { renderPrompt, type Assessment } from '../risk.ts';
import { RunStore, isFinal } from '../runs/store.ts';
import { assessRequest } from './tier.ts';
import type { PaneStore } from './sessions.ts';
import { decide, readPolicy } from '../schedule/autonomy.ts';

export const PERMIT_TOOL = 'mcp__onecrew__approve';
export const ANSWER_WAIT_MS = 10 * 60_000;

/** Approve once, reject, remember for this session (never for a high-risk request), ask for a different way, or stop the session. */
export type Answer = 'yes' | 'no' | 'always' | 'modify' | 'cancel';
export const ANSWERS: readonly Answer[] = ['yes', 'no', 'always', 'modify', 'cancel'];

export const askFile = (store: PaneStore, id: string): string => join(store.dir, `${id}.ask`);
const answerFile = (store: PaneStore, id: string): string => join(store.dir, `${id}.answer`);

/** The tool a session is waiting to be allowed, or null. */
export function pendingAsk(store: PaneStore, id: string): string | null {
  try { return (JSON.parse(readFileSync(askFile(store, id), 'utf8')) as { tool: string }).tool; } catch { return null; }
}

export function answerAsk(store: PaneStore, id: string, answer: Answer): void {
  writeFileSync(answerFile(store, id), answer, { mode: 0o600 });
}

/** A question left by a reply that ended is not carried into the next one. */
export function clearAsk(store: PaneStore, id: string): void {
  rmSync(askFile(store, id), { force: true });
  rmSync(answerFile(store, id), { force: true });
}

/** The settings file that gives one session's program this server. */
export function permitConfig(store: PaneStore, id: string, entry: string, where?: { root: string; home?: string }): string {
  mkdirSync(store.dir, { recursive: true });
  const file = join(store.dir, `${id}.permit.json`);
  writeFileSync(file, JSON.stringify({ mcpServers: { onecrew: { command: process.execPath, args: [entry, 'agent', 'permit', id, ...(where ? ['--root', where.root, ...(where.home ? ['--home', where.home] : [])] : [])] } } }), { mode: 0o600 });
  return file;
}

const describe = (input: Record<string, unknown>): string => String(input.command ?? input.file_path ?? input.url ?? input.pattern ?? '').split('\n')[0]!.slice(0, 160);

/** The run this session is in now, so what is asked and answered is written to its record and event stream. */
function currentRun(store: PaneStore, id: string): { runs: RunStore; run: string } | undefined {
  const runs = new RunStore(store.root, store.home);
  const run = runs.list().find((r) => r.session === id && !isFinal(r.state));
  return run ? { runs, run: run.id } : undefined;
}

/** Puts one question to the person and waits for the answer. A low-risk request is not asked about. */
export async function ask(store: PaneStore, id: string, tool: string, input: Record<string, unknown>, waitMs = ANSWER_WAIT_MS, pollMs = 250): Promise<Answer> {
  const a: Assessment = assessRequest(store.root, tool, input);
  if (a.tier === 'low') return 'yes';
  // An unattended session (a scheduled job) carries its own policy; one a person sits in has none and always asks.
  const policy = readPolicy(store, id);
  const verdict = policy ? decide(policy, a.tier) : 'ask';
  if (policy) waitMs = policy.waitMinutes * 60_000;
  clearAsk(store, id);
  mkdirSync(store.dir, { recursive: true });
  const detail = redact(describe(input)).split(`${store.root}${sep}`).join('');
  const where = currentRun(store, id);
  const record = (decision: 'requested' | 'allowed' | 'refused', extra: Record<string, unknown> = {}): void => {
    where?.runs.note(where.run, 'approval', { tool, decision, tier: a.tier, detail, ...extra });
  };
  if (verdict !== 'ask') {
    const allowed = verdict === 'allow';
    record(allowed ? 'allowed' : 'refused', { answer: `policy: ${policy!.autonomy}${a.tier === 'high' && allowed ? ', auto-approved by the job' : ''}` });
    store.say(id, [`${allowed ? '+' : '-'} ${tool} ${detail}`.trimEnd() + `  (${a.tier} risk, ${allowed ? 'allowed' : 'refused'} by policy ${policy!.autonomy})`]);
    return allowed ? 'yes' : 'no';
  }
  record('requested');
  // A question put to a person is where the run now is, and the state says so. The answer returns it to its work;
  // a run that never entered a working state (or is already blocked) is not put on hold.
  const resume = where?.runs.get(where.run)?.state;
  if (resume && !['CREATED', 'BLOCKED', 'WAITING_FOR_APPROVAL'].includes(resume)) where?.runs.move(where.run, 'WAITING_FOR_APPROVAL', `asking about ${tool}`.trim());
  writeFileSync(askFile(store, id), JSON.stringify({ tool, detail, tier: a.tier }), { mode: 0o600 });
  store.say(id, [`? ${tool} ${detail}`.trimEnd(), ...renderPrompt(String(input.command ?? detail), a).filter((l) => !l.includes('answers:')).map((l) => `  ${l}`), `  type  yes  ·  no  ·  ${a.tier === 'high' ? 'modify  ·  cancel (always is not offered for high risk)' : 'always (this tool, this session)  ·  modify  ·  cancel'}`]);
  const until = Date.now() + waitMs;
  try {
    while (Date.now() < until) {
      if (existsSync(answerFile(store, id))) {
        const answer = readFileSync(answerFile(store, id), 'utf8').trim();
        // An answer read half written is read again.
        if ((ANSWERS as readonly string[]).includes(answer)) {
          // A high-risk request is never remembered: each one is asked.
          const given = answer === 'always' && a.tier === 'high' ? 'yes' : (answer as Answer);
          store.say(id, [`  answered: ${given}${given !== answer ? ' (once; always is not accepted for high risk)' : ''}`]);
          record(given === 'yes' || given === 'always' ? 'allowed' : 'refused', { answer: given });
          if (given === 'cancel') where?.runs.cancelSession(id);
          else if (resume) where?.runs.move(where.run, resume, `answered ${given}; back to work`);
          return given;
        }
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    record('refused', { answer: 'no answer' });
    // Said where the question is, so a refusal nobody gave is not a surprise at the end of the reply.
    store.say(id, [`  answered: nobody, in ${Math.max(1, Math.round(waitMs / 60_000))} min`]);
    if (resume) where?.runs.move(where.run, resume, 'no answer; the tool was refused');
    return 'no';
  } finally {
    clearAsk(store, id);
  }
}

/**
 * What to say at the end of a reply that was refused a tool, from what was asked in it: the person's own no is no
 * error, and a question nobody answered says so. Undefined when the tool was refused without a question.
 */
export function refusal(lines: readonly string[], tool: string): string | undefined {
  let asked = '', said = '';
  for (const line of lines.slice(lines.findLastIndex((l) => l.startsWith('you> ')) + 1)) {
    asked = /^\? (\S+)/.exec(line)?.[1] ?? asked;
    const answer = /^ {2}answered: (\w+)/.exec(line)?.[1];
    // Of several questions, one left unanswered is what the person does not know about.
    if (asked === tool && answer && !/^(yes|always)$/.test(answer) && said !== 'nobody') said = answer;
  }
  if (!said) return undefined;
  return said === 'nobody' ? `! ${tool} was not allowed. Its question was not answered in time. To allow it: allow ${tool}, then ask again` : `-- refused: you answered ${said} to ${tool}`;
}

interface Message { id?: number | string; method?: string; params?: Record<string, unknown> }

/** The reply to one message of the protocol, or null for a notification. */
export async function reply(store: PaneStore, session: string, m: Message, waitMs?: number, pollMs?: number): Promise<object | null> {
  if (m.id === undefined) return null;
  const ok = (result: object) => ({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'onecrew', version: '1' } });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') return ok({ tools: [{ name: 'approve', description: 'Asks the person whether a tool may be used.', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] });
  if (m.method === 'tools/call') {
    const args = (m.params?.arguments ?? {}) as { tool_name?: string; input?: Record<string, unknown> };
    const tool = String(args.tool_name ?? 'a tool');
    const input = args.input ?? {};
    const answer = await ask(store, session, tool, input, waitMs, pollMs);
    if (answer === 'always') {
      const s = store.list().find((x) => x.id === session);
      if (s) store.save({ ...s, allowed: [...new Set([...(s.allowed ?? []), tool])] });
    }
    const decision = answer === 'no' ? { behavior: 'deny', message: 'The person did not allow this.' } : answer === 'modify' ? { behavior: 'deny', message: 'The person asks for a different way to do this; propose another approach.' } : answer === 'cancel' ? { behavior: 'deny', message: 'The person ended this session. Stop.' } : { behavior: 'allow', updatedInput: input };
    return ok({ content: [{ type: 'text', text: JSON.stringify(decision) }] });
  }
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } };
}

export async function servePermit(store: PaneStore, session: string, input: NodeJS.ReadableStream = process.stdin, write: (line: string) => void = (l) => { process.stdout.write(l); }): Promise<number> {
  const waiting: Promise<void>[] = [];
  for await (const line of createInterface({ input })) {
    let m: Message;
    try { m = JSON.parse(line) as Message; } catch { continue; }
    waiting.push(reply(store, session, m).then((r) => { if (r) write(`${JSON.stringify(r)}\n`); }));
  }
  // The program has gone: nobody is left to answer to.
  clearAsk(store, session);
  return 0;
}
