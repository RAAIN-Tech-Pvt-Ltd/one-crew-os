/**
 * How a session's transcript is written down. Every line is either what someone said, or starts with a mark that says
 * what it is. What the agent said is kept apart from the marks, so a quote or a dash in a reply is never read as a step.
 */

/** Goes before a line the agent said that would otherwise read as a mark. It takes no room and is never shown. */
export const SAID = '\u2063';
/** What starts a line of an edit. */
export const EDIT_MARK = '±';
/** What a step gave back: `⎿<how many steps back> ok|failed <milliseconds>`, then `⎿ ` and a line of it each. */
export const RESULT = '⎿';
/** A line of the agent's own task list: `☰x done`, `☰~ being done`, `☰- to do`. */
export const PLAN = '☰';
/** A line the agent thought before it answered. */
export const THOUGHT = '∴';

const LOOKS_MARKED = /^(?:[\s>!?±⎿☰∴\u2063]|-- |you> |changes: |[+-] .*\((?:low|medium|high) risk,)/;
/** What the agent said, as transcript lines. */
export const saidLines = (text: string): string[] => text.split(/\r?\n/).map((l) => (!l.trim() ? '' : LOOKS_MARKED.test(l) ? SAID + l : l));
export const isSaid = (line: string): boolean => line.startsWith(SAID);
export const unsaid = (line: string): string => (line.startsWith(SAID) ? line.slice(SAID.length) : line);

export interface Task { title: string; status: 'pending' | 'in_progress' | 'completed' }
const STATES = { completed: 'x', in_progress: '~', pending: '-' } as const;
export const planLines = (tasks: readonly Task[]): string[] => tasks.map((t) => `${PLAN}${STATES[t.status]} ${t.title.replace(/\s+/g, ' ')}`);
export function taskOf(line: string): Task | undefined {
  const m = /^☰([x~-]) (.*)$/.exec(line);
  return m ? { title: m[2]!, status: m[1] === 'x' ? 'completed' : m[1] === '~' ? 'in_progress' : 'pending' } : undefined;
}

export interface Outcome { back: number; ok: boolean; ms: number }
export const resultHead = (o: Outcome): string => `${RESULT}${o.back} ${o.ok ? 'ok' : 'failed'} ${Math.round(o.ms)}`;
export function outcomeOf(line: string | undefined): Outcome | undefined {
  const m = /^⎿(\d+) (ok|failed) (\d+)$/.exec(line ?? '');
  return m ? { back: Number(m[1]), ok: m[2] === 'ok', ms: Number(m[3]) } : undefined;
}

/** `3s`, `2m 5s`; nothing for a step too quick to matter. */
export const tookOf = (ms: number): string => { const s = Math.round(ms / 1000); return s < 1 ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

/** A tool of a connected server is named `mcp__server__tool` by the programs. */
export const toolName = (tool: string): string => tool.replace(/^mcp__(.+?)__(.+)$/, '$1.$2');

const ESCAPES = /\u001b\[[\d;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
/** The part of a tool's answer worth a reader's look: how much was found, the end of a command's output, the failure. */
export function resultLines(tool: string, ok: boolean, output = ''): string[] {
  const all = output.replace(ESCAPES, '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<\/?tool_use_error>/g, '')
    .split('\n').map((l) => l.replace(/.*\r(?=.)/, '').trimEnd().slice(0, 240)).filter((l) => l.trim());
  if (!all.length) return [];
  if (ok) {
    if (/^(edit|multiedit|write|write_file|replace|notebookedit|apply_patch|todowrite|write_todos|file_change)$/i.test(tool)) return [];
    if (/^(read|read_file|read_many_files|notebookread)$/i.test(tool)) return [`${all.length} line${all.length === 1 ? '' : 's'}`];
    if (/^(grep|glob|ls|list|list_directory|search_file_content|grep_search)$/i.test(tool)) return [/^no (files|matches) found/i.test(all[0]!) ? 'nothing found' : `${all.length} line${all.length === 1 ? '' : 's'} found`];
  }
  const most = ok ? 4 : 10;
  if (all.length <= most) return all;
  // A command says how it went at its end; anything else is known by its start.
  return /^(bash|shell|command|powershell|run_shell_command|exec)$/i.test(tool) ? [`… ${all.length - most + 1} lines before`, ...all.slice(1 - most)] : [...all.slice(0, most - 1), `… ${all.length - most + 1} more lines`];
}

/** An open fence of code: the marks that close it. */
export type Fence = string | undefined;
/** The fence that is open after this line, and whether the line itself is one. */
export function fence(line: string, open: Fence): { open: Fence; edge: boolean; lang: string } {
  const m = /^\s*(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(line);
  if (!m) return { open, edge: false, lang: '' };
  if (open === undefined) return { open: m[1]!, edge: true, lang: m[2]! };
  return m[1]!.startsWith(open) && !m[2] ? { open: undefined, edge: true, lang: '' } : { open, edge: false, lang: '' };
}

/**
 * The transcript in the order it is read: what each step gave back stands under that step, also when several ran at
 * once, and of the task lists of one reply only the last is kept.
 */
export function arrange(lines: readonly string[]): string[] {
  const steps: number[] = [], under = new Map<number, string[]>(), gone = new Set<number>();
  let plan: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith('you> ')) plan = [];
    else if (l.startsWith('> ')) steps.push(i);
    else if (l.startsWith(PLAN) && !lines[i - 1]?.startsWith(PLAN)) {
      for (const n of plan) gone.add(n);
      plan = [];
      for (let n = i; lines[n]?.startsWith(PLAN); n++) plan.push(n);
    }
    const head = outcomeOf(l);
    if (!head) continue;
    const step = steps.at(-head.back), block = [resultHead({ ...head, back: 1 })];
    gone.add(i);
    while (lines[i + 1]?.startsWith(`${RESULT} `)) { block.push(lines[++i]!); gone.add(i); }
    if (step !== undefined) under.set(step, block);
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (gone.has(i)) continue;
    out.push(lines[i]!);
    const block = under.get(i);
    if (!block) continue;
    while (lines[i + 1]?.startsWith(EDIT_MARK)) out.push(lines[++i]!);
    out.push(...block);
  }
  return out;
}
