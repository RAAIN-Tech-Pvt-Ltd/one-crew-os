/**
 * The steps of a reply, folded. A reply is read for what it says; the tools it used on the way are one line that opens.
 * Only finished work is folded: the steps of a reply that is still running stay in view.
 */

/** A line of a conversation ready to show; `fold` is the place of the run of steps it opens or closes. */
export interface Line { text: string; fold?: number; open?: boolean }

const STEP = /^ *> \S/;
const ASKED = /^\? (\S+) ?(.*)$/;
/** What belongs to a run of steps: a step, and what a sub-agent said under one. */
const inside = (l: string): boolean => STEP.test(l) || l.startsWith('    ');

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
  for (const s of steps) { const name = /^> ([^\s:]+)/.exec(s)?.[1]; if (name) n.set(name, (n.get(name) ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, count]) => `${name} ${count}`).join(', ');
}

/** A conversation with each run of two or more steps as one line, except those opened and the reply still being written. */
export function foldSteps(lines: readonly string[], opened: ReadonlySet<number> | 'all', busy: boolean): Line[] {
  const live = busy ? lines.map((l) => l.startsWith('you> ')).lastIndexOf(true) : lines.length;
  const out: Line[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length;) {
    if (/^\s*```/.test(lines[i]!)) fenced = !fenced;
    let end = i;
    if (!fenced && STEP.test(lines[i]!)) while (end < lines.length && inside(lines[end]!)) end++;
    const steps = lines.slice(i, end).filter((l) => l.startsWith('> '));
    if (steps.length < 2 || i > live) { out.push({ text: lines[i]! }); i++; continue; }
    const open = opened === 'all' || opened.has(i);
    out.push({ text: `${steps.length} steps · ${tools(steps)}`, fold: i, open });
    if (open) out.push(...lines.slice(i, end).map((text) => ({ text })));
    i = end;
  }
  return out;
}
