/**
 * The steps of a reply, folded. A reply is read for what it says; the tools it used on the way are one line that opens.
 * Only finished work is folded: the steps of a reply that is still running stay in view.
 */

import { EDIT_MARK, fence, outcomeOf, RESULT, THOUGHT, toolName, unsaid, type Fence } from './transcript.ts';

/** A line of a conversation ready to show; `fold` is the place of the run of steps it opens or closes. */
export interface Line { text: string; fold?: number; open?: boolean; /** A step that is still running. */ live?: boolean }

const STEP = /^ *> [A-Za-z_]/;
const ASKED = /^\? (\S+) ?(.*)$/;
/** What belongs to a run of steps: a step, what it gave back, what was thought between two, and a sub-agent's lines. */
const inside = (l: string): boolean => STEP.test(l) || l.startsWith('    ') || l.startsWith(RESULT) || l.startsWith(THOUGHT);

const ANSWERS: Record<string, string> = { yes: 'allowed', always: 'always allowed', no: 'refused', modify: 'refused, asked for another way', cancel: 'stopped' };

/** A question and its notes as one line with the answer; one still open is left to the card that asks it. */
export function foldQuestions(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const asked = ASKED.exec(lines[i]!);
    if (!asked || !lines[i + 1]?.startsWith('  ')) { out.push(lines[i]!); continue; }
    let answer: string | undefined;
    while (answer === undefined && lines[i + 1]?.startsWith('  ') && !STEP.test(lines[i + 1]!)) answer = /^ {2}answered: (\w+)/.exec(lines[++i]!)?.[1];
    if (answer !== undefined) out.push(`? ${asked[1]} ${asked[2]}`.trimEnd() + ` · ${ANSWERS[answer] ?? answer}`);
  }
  return out;
}

/** The tools of a run of steps, the most used first: `Read 5, Bash 2`. */
export function tools(steps: readonly string[]): string {
  const n = new Map<string, number>();
  for (const s of steps) { const name = /^> ([^\s:]+)/.exec(s)?.[1]; if (name) n.set(toolName(name), (n.get(toolName(name)) ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, count]) => `${name} ${count}`).join(', ');
}

/** A conversation with each run of two or more steps as one line, except those opened and the reply still being written. */
export function foldSteps(lines: readonly string[], opened: ReadonlySet<number> | 'all', busy: boolean): Line[] {
  const live = busy ? lines.map((l) => l.startsWith('you> ')).lastIndexOf(true) : lines.length;
  const out: Line[] = [];
  let code: Fence;
  const isOpen = (i: number): boolean => opened === 'all' || opened.has(i);
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    code = line.startsWith('you> ') ? undefined : fence(unsaid(line), code).open;
    let end = i;
    if (code === undefined && line.startsWith(THOUGHT)) {
      while (lines[end]?.startsWith(THOUGHT)) end++;
      out.push({ text: `Thought · ${line.slice(1).trim()}`, fold: i, open: isOpen(i) });
      if (isOpen(i)) out.push(...lines.slice(i, end).map((text) => ({ text })));
      i = end;
      continue;
    }
    // An edit stays in view with the lines it changed: it is what a reader looks for.
    const edit = (n: number): boolean => lines[n + 1]?.startsWith(EDIT_MARK) === true;
    if (code === undefined && STEP.test(line)) while (end < lines.length && inside(lines[end]!) && !edit(end)) end++;
    // What was thought after the last step belongs to what comes next.
    while (end > i && lines[end - 1]!.startsWith(THOUGHT)) end--;
    const steps = lines.slice(i, end).filter((l) => l.startsWith('> '));
    if (steps.length < 2 || i > live) {
      let next = i + 1;
      while (lines[next]?.startsWith(EDIT_MARK)) next++;
      out.push({ text: line, ...(busy && i > live && line.startsWith('> ') && !outcomeOf(lines[next]) ? { live: true } : {}) });
      i++;
      continue;
    }
    const failed = lines.slice(i, end).filter((l) => outcomeOf(l)?.ok === false).length;
    out.push({ text: `${steps.length} steps · ${tools(steps)}${failed ? ` · ${failed} failed` : ''}`, fold: i, open: isOpen(i) });
    if (isOpen(i)) out.push(...lines.slice(i, end).map((text) => ({ text })));
    i = end;
  }
  return out;
}
