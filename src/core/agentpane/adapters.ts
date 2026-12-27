/**
 * One turn of a coding agent without its own screen: the command to run for each provider, and its structured output
 * read into the few things the pane shows. The request goes on standard input, never in an argument. An agent may
 * change files only when the person turned edits on for the session.
 */
import type { Provider as CanonicalProvider } from '../capacity/accounts.ts';
import { EDIT_MARK, planLines, saidLines, type Task } from './transcript.ts';

/** The providers the pane can drive; the same `Provider` type as the rest of the product, minus `other`. */
export type PaneProvider = Exclude<CanonicalProvider, 'other'>;
export const PANE_PROVIDERS: PaneProvider[] = ['claude', 'codex', 'gemini', 'opencode'];

/** Each provider as a person names it. */
export const PROVIDER_NAMES: Record<PaneProvider, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };

export interface TurnRequest { resume?: string; edits: boolean; model?: string; effort?: string; allowed?: string[]; permit?: { config: string; tool: string } }

export function turnCommand(provider: PaneProvider, r: TurnRequest): { cmd: string; args: string[] } {
  const model = r.model ? ['--model', r.model] : [];
  const claudeEffort = r.effort ? ['--effort', r.effort] : [];
  const codexEffort = r.effort ? ['-c', `model_reasoning_effort=${r.effort}`] : [];
  const ask = r.permit ? ['--mcp-config', r.permit.config, '--permission-prompt-tool', r.permit.tool] : [];
  if (provider === 'claude') return { cmd: 'claude', args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...(r.allowed?.length ? ['--allowedTools', r.allowed.join(',')] : []), ...(r.resume ? ['--resume', r.resume] : []), ...(r.edits ? ['--permission-mode', 'acceptEdits'] : []), ...model, ...claudeEffort, ...ask] };
  // OpenCode may change files unless told otherwise: its planning agent only reads.
  if (provider === 'opencode') return { cmd: 'opencode', args: ['run', '--format', 'json', '--standalone', ...(r.resume ? ['--session', r.resume] : []), ...(r.edits ? [] : ['--agent', 'plan']), ...model] };
  if (provider === 'codex') return { cmd: 'codex', args: ['exec', ...(r.resume ? ['resume', r.resume] : []), '--json', ...(r.resume ? [] : ['--sandbox', r.edits ? 'workspace-write' : 'read-only']), ...model, ...codexEffort, '-'] };
  return { cmd: 'gemini', args: ['--output-format', 'stream-json', ...(r.resume ? ['--resume', r.resume] : []), ...(r.edits ? ['--approval-mode', 'auto_edit'] : []), ...model, '-p', '.'] };
}

export type PaneEvent =
  | { kind: 'session'; id: string; model?: string; commands?: string[] }
  | { kind: 'text'; text: string; sub?: boolean }
  /** `id` is the provider's own id for the call, when it gives one: the end of the call is matched to it. */
  | { kind: 'tool'; name: string; detail: string; sub?: boolean; id?: string; /** The call that started the sub-agent making this one. */ parent?: string; /** Lines an edit takes out and puts in, each led by - or +. */ edit?: string[] }
  /** A sub-agent was started: its name, and the model the agent named for that call, when it named one. */
  | { kind: 'subagent'; name: string; model?: string }
  | { kind: 'tool-end'; id: string; ok: boolean; /** What the tool gave back, for providers that send it. */ output?: string; /** How long it took, when the provider says so. */ ms?: number }
  /** What the agent thought before it answered, when its program shows that. */
  | { kind: 'thought'; text: string }
  /** The agent's own task list, as it last wrote it; a provider that has none never sends this. */
  | { kind: 'plan'; tasks: Task[]; sub?: boolean }
  | { kind: 'error'; text: string }
  | { kind: 'done' }
  | { kind: 'delta'; text: string }
  | { kind: 'context'; used?: number; window?: number }
  | { kind: 'denied'; tool: string }
  | { kind: 'step-id'; id: string; command: string; sub?: boolean }
  | { kind: 'step-end'; id: string; ok: boolean }
  | { kind: 'usage'; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number }
  | { kind: 'limits'; windows: Record<string, { used_percentage: number; resets_at: number }> }
  | { kind: 'unknown'; type: string };

type Json = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** What a call was given, in a line: the file, the command, what was looked for and where. */
const short = (v: unknown): string => {
  const o = (v ?? {}) as Json;
  const place = text(o.path) || text(o.dir_path) || text(o.directory);
  const looked = text(o.pattern) || text(o.query);
  const said = text(o.file_path) || text(o.filePath) || text(o.absolute_path) || text(o.notebook_path) || text(o.command) || (looked && place ? `${looked} in ${place}` : looked)
    || text(o.url) || place || text(o.skill) || text(o.description) || text(o.prompt) || text(o.name) || (Object.values(o).find((x): x is string => typeof x === 'string' && x.trim() !== '') ?? '');
  const lines = said.trim().split('\n');
  return `${lines[0]!.trimEnd().slice(0, 300)}${lines.length > 1 && text(o.command) ? ' …' : ''}`;
};

const MOST_EDIT = 14;
/** The lines an edit changes, without those it leaves as they were at its start and end; a long one is cut and says so. */
export function editLines(input: unknown): string[] {
  const o = (input ?? {}) as Json, edits = Array.isArray(o.edits) ? o.edits as Json[] : [o];
  const patch = text(o.patchText) || text(o.patch);
  const all = patch ? patch.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).map((l) => `${l[0]} ${l.slice(1).replace(/\r$/, '').slice(0, 200)}`) : edits.flatMap((e) => {
    const old = e.old_string ?? e.oldString;
    const was = text(old).split('\n'), now = (old === undefined ? text(o.content) : text(e.new_string ?? e.newString)).split('\n');
    while (was.length && now.length && was[0] === now[0]) { was.shift(); now.shift(); }
    while (was.length && now.length && was.at(-1) === now.at(-1)) { was.pop(); now.pop(); }
    const lead = (sign: string, l: string[]): string[] => (l.length === 1 && !l[0] ? [] : l.map((x) => `${sign} ${x.replace(/\r$/, '').slice(0, 200)}`));
    return [...lead('-', was), ...lead('+', now)];
  });
  return all.length > MOST_EDIT ? [...all.slice(0, MOST_EDIT - 1), `  … ${all.length - MOST_EDIT + 1} more lines`] : all;
}

const EDITS = /^(edit|multiedit|write|write_file|replace|patch|apply_patch)$/i;
const editOf = (tool: string, input: unknown): { edit?: string[] } => { const edit = EDITS.test(tool) ? editLines(input) : []; return edit.length ? { edit } : {}; };

/** The sub-agent a tool call starts, for the programs that start one with a tool of its own. */
function startsAgent(tool: string, input: unknown): PaneEvent[] {
  if (!/^(agent|task|spawn_agent)$/i.test(tool)) return [];
  const o = (input ?? {}) as Json;
  return [{ kind: 'subagent', name: text(o.subagent_type) || text(o.agent_type) || text(o.agent_name) || 'general-purpose', ...(text(o.model) ? { model: text(o.model) } : {}) }];
}

/** A tool result's text: Claude sends a string, or blocks of which only the text ones are kept. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter((b): b is Json => (b as Json)?.type === 'text').map((b) => text(b.text)).join('\n') : '';
}

const PLANS = /^(todowrite|write_todos)$/i;
/** The tasks of a call that writes the agent's list, kept to three states; one that was given up is no longer listed. */
function todos(input: unknown): Task[] {
  const list = ((input ?? {}) as Json).todos;
  if (!Array.isArray(list)) return [];
  return list.filter((t: Json) => t.status !== 'cancelled').flatMap((t: Json) => (text(t.content) || text(t.description) ? [{ title: (text(t.content) || text(t.description)).slice(0, 200), status: t.status === 'completed' ? 'completed' as const : t.status === 'in_progress' ? 'in_progress' as const : 'pending' as const }] : [])).slice(0, 50);
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** What a turn used, as its program reports it; nothing for a command that asked no model. */
function used(input: number, output: number, cacheRead: number, cacheWrite: number, cost?: unknown): PaneEvent[] {
  return input + output + cacheRead + cacheWrite ? [{ kind: 'usage', input, output, cacheRead, cacheWrite, ...(typeof cost === 'number' ? { costUsd: cost } : {}) }] : [];
}

/** The size of the conversation's window, from the model that holds the most: helpers use smaller ones. */
function windowSize(models: unknown): PaneEvent[] {
  const size = Math.max(0, ...Object.values((models ?? {}) as Record<string, Json>).map((m) => num(m?.contextWindow)));
  return size ? [{ kind: 'context', window: size }] : [];
}

/** The share of each window an account has used, from Claude's own report during a reply. */
function windowsOf(info: Json): PaneEvent[] {
  const found: Record<string, { used_percentage: number; resets_at: number }> = {};
  for (const [name, w] of Object.entries((info.unifiedWindows ?? {}) as Record<string, Json>)) {
    if ((name === 'five_hour' || name === 'seven_day') && typeof w?.utilization === 'number' && typeof w.resetsAt === 'number') found[name] = { used_percentage: Math.round(w.utilization * 1000) / 10, resets_at: w.resetsAt };
  }
  return Object.keys(found).length ? [{ kind: 'limits', windows: found }] : [];
}

/** Whether a shell command runs tests or checks. */
export const isTestCommand = (command: string): boolean => /\b(test|tests|pytest|jest|vitest|rspec|check)\b/i.test(command) && !/\b(git|grep|cat|ls)\b/.test(command.split(/\s+/)[0] ?? '');

/** A command as the person would type it, without the shell Codex runs it in. */
const typed = (command: string): string => { const m = /^\S*(?:bash|zsh|sh)(?:\.exe)?"? -l?c (['"]?)([\s\S]*)\1$/.exec(command) ?? /^"?\S*(?:powershell|pwsh)(?:\.exe)?"?(?: -\w+)*? -Command (['"]?)([\s\S]*)\1$/i.exec(command); return m ? m[2]! : command; };

/** What Codex says of one thing it does, when it starts and when it ends; `ended` adds how it went. */
function codexItem(item: Json, ended: boolean): PaneEvent[] {
  const id = text(item.id), kind = text(item.type), key = id ? { id } : {};
  const failed = item.status === 'failed' || item.status === 'declined' || Boolean(item.error);
  const over = (ok: boolean, output = ''): PaneEvent[] => (ended && id ? [{ kind: 'tool-end', id, ok, ...(output ? { output } : {}) }] : []);
  if (kind === 'agent_message') return ended ? [{ kind: 'text', text: text(item.text) }] : [];
  if (kind === 'reasoning') return ended && text(item.text) ? [{ kind: 'thought', text: text(item.text) }] : [];
  if (kind === 'error') return ended ? [{ kind: 'error', text: text(item.message) }] : [];
  if (kind === 'todo_list') {
    const items = Array.isArray(item.items) ? item.items as Json[] : [], doing = items.findIndex((t) => !t.completed);
    return items.length ? [{ kind: 'plan', tasks: items.map((t, i): Task => ({ title: text(t.text).slice(0, 200), status: t.completed ? 'completed' : i === doing && !ended ? 'in_progress' : 'pending' })).slice(0, 50) }] : [];
  }
  if (kind === 'command_execution') {
    const command = typed(text(item.command)), detail = short({ command }), ok = typeof item.exit_code === 'number' ? item.exit_code === 0 : !failed;
    const tests = ended && isTestCommand(detail) && typeof item.exit_code === 'number';
    return [{ kind: 'tool', name: 'command', detail, ...key }, ...(tests ? [{ kind: 'step-id' as const, id: id || detail, command: detail }, { kind: 'step-end' as const, id: id || detail, ok }] : []), ...over(ok, text(item.aggregated_output))];
  }
  if (kind === 'file_change') {
    // What changed is known once it is done, one step to a file.
    if (!ended) return [];
    const changes = Array.isArray(item.changes) ? item.changes as Json[] : [];
    return changes.flatMap((c, i): PaneEvent[] => [{ kind: 'tool', name: c.kind === 'add' ? 'Write' : c.kind === 'delete' ? 'Delete' : 'Edit', detail: text(c.path), ...(id ? { id: `${id}/${i}` } : {}) }, ...(id ? [{ kind: 'tool-end' as const, id: `${id}/${i}`, ok: !failed }] : [])]);
  }
  if (kind === 'web_search') return ended || text(item.query) ? [{ kind: 'tool', name: 'WebSearch', detail: text(item.query), ...key }, ...over(!failed)] : [];
  if (kind === 'mcp_tool_call') return [{ kind: 'tool', name: `mcp__${text(item.server) || 'server'}__${text(item.tool) || 'tool'}`, detail: short(item.arguments), ...key }, ...over(!failed, text((item.error as Json | undefined)?.message) || resultText((item.result as Json | undefined)?.content))];
  return ended ? [{ kind: 'tool', name: text(item.tool) || kind || 'step', detail: short({ prompt: item.prompt }), ...key }, ...startsAgent(text(item.tool), item), ...over(!failed)] : [];
}

/** One line of a provider's output. A line that is not JSON is the program speaking for itself, and is shown. */
export function readLine(provider: PaneProvider, line: string): PaneEvent[] {
  if (!line.trim()) return [];
  let e: Json;
  try { e = JSON.parse(line) as Json; } catch { return [{ kind: 'text', text: line }]; }
  const type = text(e.type);
  if (provider === 'claude') {
    if (type === 'system') {
      // The program says which commands and skills it offers; they are suggested as its own.
      const commands = Array.isArray(e.slash_commands) ? e.slash_commands.filter((c): c is string => typeof c === 'string' && /^\/?[\w:-]+$/.test(c)) : [];
      return text(e.session_id) ? [{ kind: 'session', id: text(e.session_id), ...(text(e.model) ? { model: text(e.model) } : {}), ...(commands.length ? { commands } : {}) }] : [];
    }
    if (type === 'assistant') {
      const sub = Boolean(e.parent_tool_use_id);
      // What this request sent is what fills the conversation's window; a sub-agent has a window of its own.
      const u = ((e.message as Json | undefined)?.usage ?? {}) as Json;
      const filled = sub ? 0 : num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
      const context: PaneEvent[] = filled ? [{ kind: 'context', used: filled }] : [];
      return [...context, ...(((e.message as Json | undefined)?.content ?? []) as Json[]).flatMap((c): PaneEvent[] => (
        c.type === 'text' ? [{ kind: 'text', text: text(c.text), sub }] : c.type === 'thinking' && !sub && text(c.thinking).trim() ? [{ kind: 'thought', text: text(c.thinking) }] : c.type === 'tool_use' ? [{ kind: 'tool', name: text(c.name), detail: short(c.input), sub, ...editOf(text(c.name), c.input), ...(text(c.id) ? { id: text(c.id) } : {}), ...(sub && text(e.parent_tool_use_id) ? { parent: text(e.parent_tool_use_id) } : {}) }, ...startsAgent(text(c.name), c.input), ...(PLANS.test(text(c.name)) && !sub ? [{ kind: 'plan' as const, tasks: todos(c.input) }] : []), ...(isTestCommand(short(c.input)) ? [{ kind: 'step-id' as const, id: text(c.id), command: short(c.input), ...(sub ? { sub } : {}) }] : [])] : []))];
    }
    if (type === 'stream_event') {
      const d = ((e.event as Json | undefined)?.delta ?? {}) as Json;
      return d.type === 'text_delta' && !e.parent_tool_use_id ? [{ kind: 'delta', text: text(d.text) }] : [];
    }
    if (type === 'result') return [...windowSize(e.modelUsage), ...used(num((e.usage as Json | undefined)?.input_tokens), num((e.usage as Json | undefined)?.output_tokens), num((e.usage as Json | undefined)?.cache_read_input_tokens), num((e.usage as Json | undefined)?.cache_creation_input_tokens), e.total_cost_usd), ...((e.permission_denials ?? []) as Json[]).map((d) => ({ kind: 'denied' as const, tool: text(d.tool_name) })), ...(e.is_error ? [{ kind: 'error' as const, text: text(e.result) || text(e.subtype) }] : []), ...(text(e.session_id) ? [{ kind: 'session' as const, id: text(e.session_id) }] : []), { kind: 'done' }];
    // A tool's result says whether the step failed; only test runs are followed.
    if (type === 'user') return (((e.message as Json | undefined)?.content ?? []) as Json[]).filter((c) => c?.type === 'tool_result').flatMap((c) => [{ kind: 'step-end' as const, id: text(c.tool_use_id), ok: !c.is_error }, { kind: 'tool-end' as const, id: text(c.tool_use_id), ok: !c.is_error, ...(resultText(c.content) ? { output: resultText(c.content) } : {}) }]);
    if (type === 'rate_limit_event') return windowsOf((e.rate_limit_info ?? {}) as Json);
    if (type === 'tool_progress') return [];
  } else if (provider === 'opencode') {
    const part = (e.part ?? {}) as Json;
    const session: PaneEvent[] = type === 'step_start' && text(e.sessionID) ? [{ kind: 'session', id: text(e.sessionID) }] : [];
    if (type === 'step_start') return session;
    if (type === 'text') return [{ kind: 'text', text: text(part.text) }];
    if (type === 'tool_use') {
      const state = (part.state ?? {}) as Json;
      const detail = short(state.input);
      const id = text(part.callID) || text(part.id), time = (state.time ?? {}) as Json, ok = state.status !== 'error', took = num(time.end) - num(time.start);
      const output = text(state.output) || text(state.error);
      const ended: PaneEvent[] = id ? [{ kind: 'tool-end', id, ok, ...(output ? { output } : {}), ...(num(time.start) && took > 0 ? { ms: took } : {}) }] : [];
      return [{ kind: 'tool', name: text(part.tool), detail, ...editOf(text(part.tool), state.input), ...(id ? { id } : {}) }, ...startsAgent(text(part.tool), state.input), ...(PLANS.test(text(part.tool)) ? [{ kind: 'plan' as const, tasks: todos(state.input) }] : []), ...ended, ...(isTestCommand(detail) ? [{ kind: 'step-id' as const, id: text(part.id), command: detail }, { kind: 'step-end' as const, id: text(part.id), ok: state.status !== 'error' }] : [])];
    }
    if (type === 'reasoning') return text(part.text).trim() ? [{ kind: 'thought', text: text(part.text) }] : [];
    if (type === 'step_finish') {
      const t = (part.tokens ?? {}) as Json;
      const cache = (t.cache ?? {}) as Json;
      const filled = num(t.input) + num(cache.read) + num(cache.write);
      return [...(filled ? [{ kind: 'context' as const, used: filled }] : []), ...used(num(t.input), num(t.output), num(cache.read), num(cache.write), part.cost), ...(part.reason === 'stop' ? [{ kind: 'done' as const }] : [])];
    }
    if (type === 'error') return [{ kind: 'error', text: text(((e.error as Json | undefined)?.data as Json | undefined)?.message) || text((e.error as Json | undefined)?.message) || text((e.error as Json | undefined)?.name) }];
  } else if (provider === 'codex') {
    if (type === 'thread.started') return [{ kind: 'session', id: text(e.thread_id) }];
    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') return codexItem((e.item ?? {}) as Json, type === 'item.completed');
    if (type === 'turn.completed') {
      const u = (e.usage ?? {}) as Json;
      return [...used(Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), num(u.output_tokens), num(u.cached_input_tokens), 0), { kind: 'done' }];
    }
    if (type === 'turn.failed' || type === 'error') return [{ kind: 'error', text: text((e.error as Json | undefined)?.message) || text(e.message) }];
    if (type === 'turn.started' || type.startsWith('item.')) return [];
  } else {
    if (type === 'init') return [{ kind: 'session', id: text(e.session_id) }];
    if (type === 'message') return e.role === 'assistant' ? [{ kind: e.delta === true ? 'delta' : 'text', text: text(e.content) }] : [];
    if (type === 'tool_use') {
      const detail = short(e.parameters);
      return [{ kind: 'tool', name: text(e.tool_name), detail, ...editOf(text(e.tool_name), e.parameters), ...(text(e.tool_id) ? { id: text(e.tool_id) } : {}) }, ...startsAgent(text(e.tool_name), e.parameters), ...(PLANS.test(text(e.tool_name)) ? [{ kind: 'plan' as const, tasks: todos(e.parameters) }] : []), ...(isTestCommand(detail) ? [{ kind: 'step-id' as const, id: text(e.tool_id), command: detail }] : [])];
    }
    if (type === 'error') return [{ kind: 'error', text: text(e.message) }];
    if (type === 'result') {
      const s = (e.stats ?? {}) as Json, cached = num(s.cached);
      return [...used(Math.max(0, num(s.input_tokens) - cached), num(s.output_tokens), cached, 0), ...(e.status === 'error' ? [{ kind: 'error' as const, text: text((e.error as Json | undefined)?.message) || 'the reply failed' }] : []), { kind: 'done' }];
    }
    if (type === 'tool_result') {
      const ok = e.status !== 'error', output = text(e.output) || text((e.error as Json | undefined)?.message);
      return [{ kind: 'step-end', id: text(e.tool_id), ok }, { kind: 'tool-end', id: text(e.tool_id), ok, ...(output ? { output } : {}) }];
    }
  }
  return [{ kind: 'unknown', type }];
}

const MOST_THOUGHT = 60;
/** An event as the transcript keeps it. What the agent says is told apart from what is said about it. */
export function showEvent(e: PaneEvent): string[] {
  if (e.kind === 'text') return e.sub ? e.text.split('\n').map((l) => `    ${l}`) : saidLines(e.text);
  // The list itself is shown in place of the call that wrote it.
  if (e.kind === 'tool') return PLANS.test(e.name) && !e.sub ? [] : [`${e.sub ? '    ' : ''}> ${e.name} ${e.detail}`.trimEnd(), ...(e.sub ? [] : (e.edit ?? []).map((l) => `${EDIT_MARK}${l}`))];
  if (e.kind === 'plan') return e.sub ? [] : planLines(e.tasks);
  if (e.kind === 'thought') { const all = e.text.split('\n').filter((l) => l.trim()); return [...all.slice(0, MOST_THOUGHT), ...(all.length > MOST_THOUGHT ? [`… ${all.length - MOST_THOUGHT} more lines`] : [])].map((l) => `∴ ${l.trim()}`); }
  if (e.kind === 'error') return e.text.split('\n').filter((l) => l.trim()).slice(0, 12).map((l) => `! ${l}`);
  if (e.kind === 'denied') return [`! ${e.tool} was not allowed. To allow it: allow ${e.tool}, then ask again`];
  return [];
}
