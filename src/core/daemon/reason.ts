/**
 * A plain reason for a failed run, taken from its own output, where the output names one. Nothing is guessed: with no
 * recognized line there is no reason.
 */
type Cause = (line: string) => string | undefined;

/** A name as settings are written, so an ordinary word in a sentence is never taken for one. */
const SETTING = '([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Z][A-Z0-9]{3,})';
const MISSING_SETTING = [
  new RegExp(`\\bmissing (?:required )?(?:env(?:ironment)?[ -]?)?(?:var(?:iable)?s?|setting)?:? *["'\`]?${SETTING}\\b`, 'i'),
  new RegExp(`\\benv(?:ironment)? var(?:iable)? *["'\`]?${SETTING}["'\`]? (?:is |was |must be )?(?:not set|not defined|missing|required|undefined|set)\\b`, 'i'),
  new RegExp(`(?:^|[\\s"'\`])${SETTING}["'\`]? (?:is not set|is not defined|is missing|is required|must be set|environment variable is (?:not set|missing|required))\\b`),
  new RegExp(`\\bKeyError: ["']${SETTING}["']`),
];

const CAUSES: Cause[] = [
  (line) => {
    const taken = /EADDRINUSE.*?(?::|port )(\d{2,5})\b|[Aa]ddress already in use.*?:(\d{2,5})\b/.exec(line);
    const port = taken?.[1] ?? taken?.[2];
    return port && `port ${port} is already in use by another program: type free to stop what holds it, or give this one another port`;
  },
  (line) => {
    // Node names a file by its path and a package by its name; only a package can be installed.
    const node = /Cannot find (?:module|package) ['"]([^'"]+)['"]/.exec(line)?.[1];
    if (node) return /^(?:[./\\]|[A-Za-z]:)/.test(node) ? `the file ${node} does not exist` : `the package ${node} is not installed`;
    const python = /ModuleNotFoundError: No module named ['"]([^'"]+)['"]/.exec(line)?.[1];
    return python && `the Python package ${python} is not installed`;
  },
  (line) => {
    const m = /(?:^|[\s:])([\w./@+-]+): (?:command )?not found\s*$/.exec(line) ?? /'([^']+)' is not recognized as an internal or external command/.exec(line) ?? /\bspawn ([\w./@+-]+) ENOENT\b/.exec(line) ?? /command not found: ([\w./@+-]+)/.exec(line);
    return m?.[1] && `the program ${m[1]} was not found: it is not installed, or this computer does not know where it is`;
  },
  (line) => {
    const node = /requires Node(?:\.js)?(?: version)? ?([<>=^~]*\s*v?\d[\w.+|<>=^~ -]*)/i.exec(line)?.[1] ?? /engine "node" is incompatible.*Expected version "([^"]+)"/i.exec(line)?.[1] ?? /EBADENGINE.*required: \{ node: '([^']+)'/.exec(line)?.[1];
    if (node) return `it needs Node.js ${node.trim().replace(/[. ]+$/, '')}, and this is another version`;
    const python = /requires (?:a different )?Python:?.*?((?:>=|==|<|~=)\s*\d[\d.]*)/i.exec(line)?.[1];
    return python && `it needs Python ${python}, and this is another version`;
  },
  (line) => {
    for (const shape of MISSING_SETTING) { const name = shape.exec(line)?.[1]; if (name && /^[A-Z0-9_]+$/.test(name)) return `the setting ${name} is missing: add it to the project's .env, or set it before starting`; }
    return undefined;
  },
];

export function failureReason(lines: readonly string[]): string | undefined {
  for (const cause of CAUSES) for (const line of lines) { const why = cause(line); if (why) return why; }
  return undefined;
}

/** The lines that say what went wrong: the last few that read as errors, else the last few printed. Stack frames are left out. */
export function errorLines(lines: readonly string[], most = 3): string[] {
  const said = lines.map((l) => l.replace(/\u001b\[[\d;]*m/g, '').trimEnd()).filter((l) => l.trim() && !/^\s+at\s/.test(l) && !/^Node\.js v\d/.test(l));
  const wrong = said.filter((l) => /\b(error|fail(ed|ure)?|exception|cannot|not found|missing|refused|denied|invalid|undefined|required)\b/i.test(l));
  return (wrong.length ? wrong : said).slice(-most);
}
