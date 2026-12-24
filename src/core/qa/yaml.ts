/**
 * The YAML a case file uses: a value, a list on one line, or a list with one item a line. Anything else is refused with
 * its line, so a case never loads by guess, and what a person's editor calls valid means the same here.
 */
export type Yaml = Record<string, string | string[]>;

/** The value without its quotes, or without the comment after it. */
function value(raw: string, line: number): string {
  const t = raw.trim();
  if (t.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*")\s*(#.*)?$/.exec(t);
    try { if (m) return JSON.parse(m[1]!) as string; } catch { /* said below */ }
    throw new Error(`line ${line}: cannot read ${t}`);
  }
  if (t.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'\s*(#.*)?$/.exec(t);
    if (!m) throw new Error(`line ${line}: cannot read ${t}`);
    return m[1]!.replace(/''/g, "'");
  }
  if (/^[|>&*!%@`{]/.test(t)) throw new Error(`line ${line}: write the text on one line, in quotes when it starts with ${t[0]}`);
  return t.replace(/(^|\s)#.*$/, '').trim();
}
const inline = (t: string, line: number): string[] => [...t.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,\s][^,]*/g)].map((m) => value(m[0], line));

export function readYaml(text: string): Yaml {
  const out: Yaml = {};
  let open: string | undefined;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (!raw.trim() || /^\s*#/.test(raw) || raw.trim() === '---') return;
    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (item) {
      if (!open) throw new Error(`line ${line}: a list item belongs under a name, such as steps:`);
      out[open] = [...(out[open] as string[]), value(item[1]!, line)];
      return;
    }
    const top = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(raw);
    if (!top) throw new Error(`line ${line}: cannot read '${raw.trim()}'`);
    const [, key, rest = ''] = top;
    if (key! in out) throw new Error(`line ${line}: '${key}' is given twice`);
    open = undefined;
    const list = /^\[(.*)\]\s*(#.*)?$/.exec(rest.trim());
    if (list) out[key!] = inline(list[1]!, line);
    else if (rest.trim() && !rest.trim().startsWith('#')) out[key!] = value(rest, line);
    else { open = key!; out[key!] = []; }
  });
  return out;
}

const plain = (t: string): string => (t !== '' && t === t.trim() && !/^[-?:,[\]{}#&*!|>'"%@`]|:\s|\s#|:$|[\n\r]/.test(t) && !/^(true|false|null|yes|no|on|off|~|[-+.\d].*)$/i.test(t) ? t : JSON.stringify(t));
export function writeYaml(v: Yaml): string {
  return Object.entries(v).map(([k, x]) => (typeof x === 'string' ? `${k}: ${plain(x)}` : k === 'needs' || k === 'tags' ? `${k}: [${x.map((t) => (/[,\]]/.test(t) ? JSON.stringify(t) : plain(t))).join(', ')}]` : `${k}:\n${x.map((t) => `  - ${plain(t)}`).join('\n')}`)).join('\n') + '\n';
}
