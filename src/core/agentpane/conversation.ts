/**
 * A session's transcript as the parts a page draws: requests, what the agent said (markdown), the steps it took, what it
 * asked for, test results, problems and the files changed. `markdown.ts` reads the same lines for the terminal.
 */
import { arrange, fence, isSaid, outcomeOf, PLAN, RESULT, taskOf, THOUGHT, unsaid, type Fence, type Task } from './transcript.ts';

export interface Step { tool: string; given: string; /** Lines an edit took out and put in. */ edit?: string[]; /** Done by an agent this one started. */ sub?: true; /** How it ended, once it has. */ ok?: boolean; ms?: number; /** What it gave back, in short. */ output?: string[] }
export type Entry =
  | { kind: 'you'; text: string } | { kind: 'said'; text: string } | { kind: 'aside'; text: string } | { kind: 'note'; text: string }
  | { kind: 'steps'; steps: Step[] }
  /** The agent's own task list, as it stood last in that reply. */
  | { kind: 'plan'; tasks: Task[] }
  | { kind: 'thought'; text: string }
  | { kind: 'asked'; tool: string; given: string; lines: string[]; answer?: string }
  | { kind: 'check'; ok: boolean; text: string }
  | { kind: 'problem'; text: string; /** The tool that was refused, when allowing it would help. */ tool?: string }
  | { kind: 'changed'; text: string; flags: string[]; run?: string };

/** The parts of a transcript, in order. A line of no known kind is what the agent said. */
export function conversation(given: readonly string[]): Entry[] {
  const lines = arrange(given);
  const out: Entry[] = [];
  let asking = false, open: Fence;
  const last = (): Entry | undefined => out.at(-1);
  const grow = (kind: 'said' | 'aside', line: string): void => {
    const e = last();
    if (e?.kind === kind) e.text += `\n${line}`;
    else if (line.trim()) out.push({ kind, text: line });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('you> ')) { out.push({ kind: 'you', text: line.slice(5) }); asking = true; open = undefined; continue; }
    if (asking && line.startsWith('     ')) { (last() as { text: string }).text += `\n${line.slice(5)}`; continue; }
    asking = false;
    if (isSaid(line)) { const text = unsaid(line); open = fence(text, open).open; grow('said', text); continue; }
    if (/^ *-- (done|failed|tests|handed|reading|refused|took|brought)\b/.test(line)) {
      open = undefined;
      if (/^-- done$/.test(line)) continue;
      const text = line.replace(/^ *-- /, '');
      const tests = /^tests (passed|failed): (.*)$/.exec(text);
      if (tests) out.push({ kind: 'check', ok: tests[1] === 'passed', text: tests[2]! });
      else out.push(text.startsWith('failed') ? { kind: 'problem', text: `The turn ${text}` } : { kind: 'note', text });
      continue;
    }
    const f = fence(line, open);
    open = f.open;
    if (f.edge || open !== undefined) { grow('said', line); continue; }
    const listed = line.startsWith(PLAN) ? taskOf(line) : undefined;
    if (listed) { const e = last(); if (e?.kind === 'plan') e.tasks.push(listed); else out.push({ kind: 'plan', tasks: [listed] }); continue; }
    if (line.startsWith(THOUGHT)) { const e = last(), text = line.slice(1).trim(); if (e?.kind === 'thought') e.text += `\n${text}`; else out.push({ kind: 'thought', text }); continue; }
    if (line.startsWith(RESULT)) {
      const e = last(), step = e?.kind === 'steps' ? e.steps.findLast((s) => !s.sub) : undefined, head = outcomeOf(line);
      if (step && head) { step.ok = head.ok; step.ms = head.ms; } else if (step) (step.output ??= []).push(line.slice(2));
      continue;
    }
    const asks = /^\? (\S+) ?(.*)$/.exec(line);
    if (asks && lines[i + 1]?.startsWith('  ')) {
      const about: string[] = [];
      while (lines[i + 1]?.startsWith('  ') && !/^ {2}answered: /.test(lines[i + 1]!)) {
        const l = lines[++i]!.slice(2);
        if (/^type {2}yes/.test(l)) break;
        if (l.trim()) about.push(l);
      }
      out.push({ kind: 'asked', tool: asks[1]!, given: asks[2]!, lines: about });
      continue;
    }
    const answered = /^ {2}answered: (.*)$/.exec(line);
    if (answered) {
      // A step may be written between a question and its answer.
      const e = out.findLast((x) => x.kind === 'asked' && x.answer === undefined);
      if (e?.kind === 'asked') { e.answer = answered[1]!; continue; }
    }
    const step = /^( *)> ([A-Za-z_]\S*) ?(.*)$/.exec(line);
    if (step) {
      const one: Step = { tool: step[2]!, given: step[3]!, ...(step[1] ? { sub: true as const } : {}) };
      const e = last();
      if (e?.kind === 'steps') e.steps.push(one); else out.push({ kind: 'steps', steps: [one] });
      continue;
    }
    if (line.startsWith('±')) { const e = last(); if (e?.kind === 'steps') (e.steps.at(-1)!.edit ??= []).push(line.slice(1)); continue; }
    if (line.startsWith('! ')) {
      const refused = /^! (\S+) was not allowed\.( Its question was not answered in time\.)?/.exec(line);
      out.push(refused ? { kind: 'problem', text: `${refused[1]} was not allowed.${refused[2] ?? ''}`, tool: refused[1]! } : { kind: 'problem', text: line.slice(2) });
      continue;
    }
    if (/^[+-] .*\((low|medium|high) risk, (allowed|refused) by policy .*\)$/.test(line)) { out.push({ kind: 'note', text: line.slice(2) }); continue; }
    if (line.startsWith('changes: ')) { out.push({ kind: 'changed', text: line.slice(9), flags: [] }); continue; }
    const e = last();
    if (e?.kind === 'changed' && line.trim()) {
      const run = /^ {2}detail: onecrew runs changes (\S+)$/.exec(line);
      if (run) { e.run = run[1]!; continue; }
      if (!e.run) { e.flags.push(line.trim()); continue; }
    }
    // Indented text is a list or code of the reply when it follows one; otherwise it is a program's own output.
    grow(line.startsWith('  ') && e?.kind !== 'said' ? 'aside' : 'said', line);
  }
  for (const e of out) if (e.kind === 'said' || e.kind === 'aside') e.text = e.text.trimEnd();
  return out;
}
