/**
 * One turn of a coding agent without its own screen: the command to run for each provider, and its structured output
 * read into the few things the pane shows. The request goes on standard input, never in an argument. An agent may
 * change files only when the person turned edits on for the session.
 */
import type { Provider as CanonicalProvider } from '../capacity/accounts.ts';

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
  | { kind: 'tool'; name: string; detail: string; sub?: boolean; id?: string; /** The call that started the sub-agent making this one. */ parent?: string }
  /** A sub-agent was started: its name, and the model the agent named for that call, when it named one. */
  | { kind: 'subagent'; name: string; model?: string }
  | { kind: 'tool-end'; id: string; ok: boolean; /** What the tool gave back, for providers that send it. */ output?: string }
  /** The agent's own task list, as it last wrote it; a provider that has none never sends this. */
  | { kind: 'plan'; tasks: { title: string; status: 'pending' | 'in_progress' | 'completed' }[]; sub?: boolean }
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
const short = (v: unknown): string => {
  const o = (v ?? {}) as Json;
  return (text(o.file_path) || text(o.command) || text(o.pattern) || text(o.description) || text(o.prompt) || '').split('\n')[0]!.slice(0, 300);
};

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

/** The tasks of a TodoWrite call, kept to the three states that tool has. */
function todos(input: unknown): Extract<PaneEvent, { kind: 'plan' }>['tasks'] {
  const list = ((input ?? {}) as Json).todos;
  if (!Array.isArray(list)) return [];
  return list.flatMap((t: Json) => (text(t.content) ? [{ title: text(t.content).slice(0, 200), status: t.status === 'completed' ? 'completed' as const : t.status === 'in_progress' ? 'in_progress' as const : 'pending' as const }] : [])).slice(0, 50);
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
        c.type === 'text' ? [{ kind: 'text', text: text(c.text), sub }] : c.type === 'tool_use' ? [{ kind: 'tool', name: text(c.name), detail: short(c.input), sub, ...(text(c.id) ? { id: text(c.id) } : {}), ...(sub && text(e.parent_tool_use_id) ? { parent: text(e.parent_tool_use_id) } : {}) }, ...startsAgent(text(c.name), c.input), ...(text(c.name).toLowerCase() === 'todowrite' && !sub ? [{ kind: 'plan' as const, tasks: todos(c.input) }] : []), ...(isTestCommand(short(c.input)) ? [{ kind: 'step-id' as const, id: text(c.id), command: short(c.input), ...(sub ? { sub } : {}) }] : [])] : []))];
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
      return [{ kind: 'tool', name: text(part.tool), detail }, ...startsAgent(text(part.tool), state.input), ...(isTestCommand(detail) ? [{ kind: 'step-id' as const, id: text(part.id), command: detail }, { kind: 'step-end' as const, id: text(part.id), ok: state.status !== 'error' }] : [])];
    }
    if (type === 'step_finish') {
      const t = (part.tokens ?? {}) as Json;
      const cache = (t.cache ?? {}) as Json;
      const filled = num(t.input) + num(cache.read) + num(cache.write);
      return [...(filled ? [{ kind: 'context' as const, used: filled }] : []), ...used(num(t.input), num(t.output), num(cache.read), num(cache.write), part.cost), ...(part.reason === 'stop' ? [{ kind: 'done' as const }] : [])];
    }
    if (type === 'error') return [{ kind: 'error', text: text(((e.error as Json | undefined)?.data as Json | undefined)?.message) || text((e.error as Json | undefined)?.message) || text((e.error as Json | undefined)?.name) }];
  } else if (provider === 'codex') {
    if (type === 'thread.started') return [{ kind: 'session', id: text(e.thread_id) }];
    if (type === 'item.completed') {
      const item = (e.item ?? {}) as Json;
      if (item.type === 'agent_message') return [{ kind: 'text', text: text(item.text) }];
      if (item.type === 'command_execution') {
        const command = text(item.command).slice(0, 100);
        return [{ kind: 'tool', name: 'command', detail: command }, ...(isTestCommand(command) && typeof item.exit_code === 'number' ? [{ kind: 'step-id' as const, id: command, command }, { kind: 'step-end' as const, id: command, ok: item.exit_code === 0 }] : [])];
      }
      if (item.type === 'error') return [{ kind: 'error', text: text(item.message) }];
      return [{ kind: 'tool', name: text(item.type), detail: '' }, ...startsAgent(text(item.tool), item)];
    }
    if (type === 'turn.completed') {
      const u = (e.usage ?? {}) as Json;
      return [...used(Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), num(u.output_tokens), num(u.cached_input_tokens), 0), { kind: 'done' }];
    }
    if (type === 'turn.failed' || type === 'error') return [{ kind: 'error', text: text((e.error as Json | undefined)?.message) || text(e.message) }];
    if (type === 'turn.started' || type.startsWith('item.')) return [];
  } else {
    if (type === 'init') return [{ kind: 'session', id: text(e.session_id) }];
    if (type === 'message') return e.role === 'assistant' ? [{ kind: 'text', text: text(e.content) }] : [];
    if (type === 'tool_use') {
      const detail = short(e.parameters);
      return [{ kind: 'tool', name: text(e.tool_name), detail }, ...startsAgent(text(e.tool_name), e.parameters), ...(isTestCommand(detail) ? [{ kind: 'step-id' as const, id: text(e.tool_id), command: detail }] : [])];
    }
    if (type === 'error') return [{ kind: 'error', text: text(e.message) }];
    if (type === 'result') return [{ kind: 'done' }];
    if (type === 'tool_result') return [{ kind: 'step-end', id: text(e.tool_id), ok: e.status !== 'error' }];
  }
  return [{ kind: 'unknown', type }];
}

export function showEvent(e: PaneEvent): string[] {
  if (e.kind === 'text') return e.text.split('\n').map((l) => (e.sub ? `    ${l}` : l));
  if (e.kind === 'tool') return [`${e.sub ? '    ' : ''}> ${e.name} ${e.detail}`.trimEnd()];
  if (e.kind === 'error') return [`! ${e.text}`];
  if (e.kind === 'denied') return [`! ${e.tool} was not allowed. To allow it: allow ${e.tool}, then ask again`];
  return [];
}
