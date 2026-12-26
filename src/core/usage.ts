/** Answers to a line a command could not follow: the few lines of its help that are about it, not the whole text. */

/** The entries of `help` (`onecrew company people add ...`, with the lines under each) that start with `typed`. */
function entries(help: string, typed: string[]): string[] {
  const out: string[] = [];
  let on = false;
  for (const line of help.split('\n')) {
    if (line.startsWith('onecrew ')) {
      const [, ...cells] = line.split(/ {2,}/)[0]!.split(' ');
      on = typed.every((t, i) => cells[i]?.split('|').includes(t));
    } else if (!/^\s/.test(line)) on = false;
    if (on) out.push(line);
  }
  return out;
}

/** The help for as much of `typed` as `help` knows; `typed` starts with the command's own name. */
export function helpFor(help: string, typed: string[]): string {
  const command = typed[0]!;
  const said = typed.filter((t) => !t.startsWith('--'));
  for (let n = Math.min(said.length, 3); n > 1; n--) {
    const found = entries(help, said.slice(0, n));
    if (found.length) return found.join('\n');
  }
  if (said.length < 2) return help;
  const parts = [...new Set(help.split('\n').filter((l) => l.startsWith(`onecrew ${command} `)).flatMap((l) => l.split(' ')[2]!.split('|')).filter((p) => /^[a-z][a-z-]*$/.test(p)))];
  return `there is no '${command} ${said[1]}'. It is one of: ${parts.join(', ')}. All of it: onecrew ${command} --help`;
}

/** The first option typed that the help for this part does not name, so a mistyped one is said and not passed over. */
export function unknownOption(help: string, typed: string[], always: readonly string[] = []): string | null {
  const about = entries(help, typed.filter((t) => !t.startsWith('--')).slice(0, 2));
  if (!about.length) return null;
  const known = new Set([...about.join('\n').matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0]).concat(always));
  return typed.find((t) => /^--[a-z]/.test(t) && !known.has(t)) ?? null;
}
