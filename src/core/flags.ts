/** Reads `--name value`, `--name=value` and flags that stand alone. A flag may be given more than once. */
export interface Flags { pos: string[]; one: (n: string) => string | undefined; all: (n: string) => string[]; has: (n: string) => boolean }

/** `bare` flags take no value; `optional` ones may stand without one. */
export function parseFlags(args: string[], bare: readonly string[], optional: readonly string[] = []): Flags {
  const pos: string[] = [], flags = new Map<string, string[]>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const [name = '', inline] = [a.slice(2).split('=')[0], a.includes('=') ? a.slice(a.indexOf('=') + 1) : undefined];
    const next = args[i + 1];
    const value = inline ?? (bare.includes(name) || next === undefined || next.startsWith('--') ? '' : (i++, next));
    if (value === '' && !bare.includes(name) && !optional.includes(name)) throw new Error(`--${name} needs a value`);
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { pos, one: (n) => flags.get(n)?.at(-1), all: (n) => flags.get(n) ?? [], has: (n) => flags.has(n) };
}
