/**
 * Finds the `git commit` and `git push` a shell line would actually run, and in which folder. Text that only mentions
 * them (a quoted message, a heredoc being written to a file) is not a command. Where in doubt it reports one: the
 * checks then run, which is the safe side.
 */
import { resolve } from 'node:path';

export interface GitWrite {
  verb: 'commit' | 'push';
  /** The folder it runs in, or null when that cannot be told from the text. */
  dir: string | null;
  /** It turns the repository's git hooks off: `--no-verify`, `commit -n` or another `core.hooksPath`. */
  skipsHooks?: boolean;
}

/** Options of `git commit` whose value is the next word, so that a message is never read as an option. */
const TAKES_VALUE = /^(--(message|file|author|date|reuse-message|reedit-message|template|fixup|squash|trailer|cleanup)|-[a-zA-Z]*[mFCct])$/;

function skipsHooks(verb: 'commit' | 'push', args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return false;
    if (a === '--no-verify') return true;
    // In `commit -nm text` the n is the option; in `-mnote` it is part of the message. `push -n` is a dry run.
    if (verb === 'commit' && /^-[a-zA-Z]*$/.test(a.replace(/[mFCctuS].*$/, '')) && /^-[^mFCctuS-]*n/.test(a)) return true;
    if (verb === 'commit' ? TAKES_VALUE.test(a) : /^(-o|--push-option|--repo)$/.test(a)) i++;
  }
  return false;
}

/** Each command a line would run, with the folder it runs in where that can be told. */
export function commandsIn(line: string, cwd: string): { words: string[]; dir: string | null }[] {
  const out: { words: string[]; dir: string | null }[] = [];
  let here: string | null = resolve(cwd);
  for (const words of segments(line)) {
    const text = words.map((w) => w.text);
    if (/^(cd|pushd|Set-Location)$/i.test(text[0]!)) { const to = text.slice(1).find((w) => !w.startsWith('-')); here = to ? folder(here, to) : null; continue; }
    const first = text.findIndex((w) => !/^\w+=/.test(w) && !/^(env|time|nohup|command)$/.test(w));
    if (first >= 0) out.push({ words: text.slice(first), dir: here });
  }
  return out;
}

interface Word {
  text: string;
}

const SHELLS = /(^|[\\/])(bash|sh|zsh|pwsh|powershell|cmd)(\.exe)?$/i;

/** Segments of words, split where the shell would start another command. Quoted text stays inside one word. */
function segments(line: string): Word[][] {
  const out: Word[][] = [[]];
  let word = '';
  let started = false;
  let quote = '';
  const heredocs: string[] = [];
  const endWord = () => { if (started) out[out.length - 1]!.push({ text: word }); word = ''; started = false; };
  const endSegment = () => { endWord(); if (out[out.length - 1]!.length) out.push([]); };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && '"\\$`'.includes(line[i + 1] ?? '')) word += line[++i];
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; started = true; }
    else if (c === '\\' && /["'\s;&|]/.test(line[i + 1] ?? '')) { if (line[i + 1] !== '\n') { word += line[i + 1]; started = true; } i++; }
    else if (c === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
      const tag = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(line.slice(i));
      if (tag) { endWord(); heredocs.push(tag[2]!); i += tag[0].length - 1; } else { word += c; started = true; }
    } else if (c === '\n') {
      const shellReadsIt = out[out.length - 1]!.concat(started ? [{ text: word }] : []).some((w) => SHELLS.test(w.text));
      endSegment();
      // A heredoc body is data, unless it is fed to a shell.
      for (const tag of heredocs.splice(0)) {
        const end = new RegExp(`\\n[\\t ]*${tag}[\\t ]*(?=\\n|$)`).exec(line.slice(i));
        if (!end) break;
        if (!shellReadsIt) i += end.index + end[0].length;
      }
    } else if (';&|()`{}'.includes(c)) endSegment();
    else if (/\s/.test(c)) endWord();
    else { word += c; started = true; }
  }
  endSegment();
  return out.filter((s) => s.length);
}

/** `/c/work` (Git Bash) and relative paths, resolved; a path with a variable in it cannot be known. */
function folder(from: string | null, to: string): string | null {
  if (/[$%*?]|^~/.test(to)) return null;
  const native = process.platform === 'win32' ? to.replace(/^\/([a-z])(\/|$)/i, '$1:/') : to;
  if (/^([a-z]:|[\\/])/i.test(native)) return resolve(native);
  return from === null ? null : resolve(from, native);
}

export function gitWrites(line: string, cwd: string): GitWrite[] {
  const found: GitWrite[] = [];
  let here: string | null = resolve(cwd);
  for (const words of segments(line)) {
    const first = words[0]!.text;
    if (/^(cd|pushd|Set-Location)$/i.test(first)) {
      const target = words.slice(1).find((w) => !w.text.startsWith('-'));
      here = target ? folder(here, target.text) : null;
      continue;
    }
    // `bash -c "..."`: the quoted text is itself a command.
    const shell = words.findIndex((w) => SHELLS.test(w.text));
    const flag = shell >= 0 ? words.findIndex((w, i) => i > shell && /^(-[a-z]*c|\/c|-Command)$/i.test(w.text)) : -1;
    if (flag >= 0 && words[flag + 1]) found.push(...gitWrites(words.slice(flag + 1).map((w) => w.text).join(' '), here ?? cwd));
    const at = words.findIndex((w) => /(^|[\\/])git(\.exe)?$/i.test(w.text));
    if (at < 0) continue;
    let dir = here;
    let i = at + 1;
    let hooksOff = false;
    for (; i < words.length && words[i]!.text.startsWith('-'); i++) {
      const option = words[i]!.text;
      if (option === '-C') dir = folder(dir, words[++i]?.text ?? '.');
      else if (option === '-c') { i++; if (/^core\.hookspath=/i.test(words[i]?.text ?? '')) hooksOff = true; }
      else if (/^--(git-dir|work-tree)/.test(option)) { dir = null; if (!option.includes('=')) i++; }
    }
    const verb = words[i]?.text;
    if (verb === 'commit' || verb === 'push') found.push({ verb, dir, ...(hooksOff || skipsHooks(verb, words.slice(i + 1).map((w) => w.text)) ? { skipsHooks: true } : {}) });
  }
  return found;
}
