/**
 * A session's transcript as the parts a page draws: requests, what the agent said (markdown), the steps it took, what it
 * asked for, test results, problems and the files changed. `markdown.ts` reads the same lines for the terminal.
 */
export interface Step { tool: string; given: string; /** Done by an agent this one started. */ sub?: true }
export type Entry =
  | { kind: 'you'; text: string } | { kind: 'said'; text: string } | { kind: 'aside'; text: string } | { kind: 'note'; text: string }
  | { kind: 'steps'; steps: Step[] }
  | { kind: 'asked'; tool: string; given: string; lines: string[]; answer?: string }
  | { kind: 'check'; ok: boolean; text: string }
  | { kind: 'problem'; text: string; /** The tool that was refused, when allowing it would help. */ tool?: string }
  | { kind: 'changed'; text: string; flags: string[]; run?: string };

/** The parts of a transcript, in order. A line of no known kind is what the agent said. */
export function conversation(lines: readonly string[]): Entry[] {
  const out: Entry[] = [];
  let asking = false, fenced = false;
  const last = (): Entry | undefined => out.at(-1);
  const grow = (kind: 'said' | 'aside', line: string): void => {
    const e = last();
    if (e?.kind === kind) e.text += `\n${line}`;
    else if (line.trim()) out.push({ kind, text: line });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('you> ')) { out.push({ kind: 'you', text: line.slice(5) }); asking = true; fenced = false; continue; }
    if (asking && line.startsWith('     ')) { (last() as { text: string }).text += `\n${line.slice(5)}`; continue; }
    asking = false;
    if (/^ *-- (done|failed|tests|handed|reading)\b/.test(line)) {
      fenced = false;
      if (/^-- done$/.test(line)) continue;
      const text = line.replace(/^ *-- /, '');
      const tests = /^tests (passed|failed): (.*)$/.exec(text);
      if (tests) out.push({ kind: 'check', ok: tests[1] === 'passed', text: tests[2]! });
      else out.push(text.startsWith('failed') ? { kind: 'problem', text: `The turn ${text}` } : { kind: 'note', text });
      continue;
    }
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; grow('said', line); continue; }
    if (fenced) { grow('said', line); continue; }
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
    const step = /^( *)> (\S+) ?(.*)$/.exec(line);
    if (step) {
      const one: Step = { tool: step[2]!, given: step[3]!, ...(step[1] ? { sub: true as const } : {}) };
      const e = last();
      if (e?.kind === 'steps') e.steps.push(one); else out.push({ kind: 'steps', steps: [one] });
      continue;
    }
    if (line.startsWith('! ')) {
      const refused = /^! (\S+) was not allowed\./.exec(line);
      out.push(refused ? { kind: 'problem', text: `${refused[1]} was not allowed.`, tool: refused[1]! } : { kind: 'problem', text: line.slice(2) });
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
