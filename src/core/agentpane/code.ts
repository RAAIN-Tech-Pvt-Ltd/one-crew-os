/** Lines of code with their comments, words, text and numbers told apart. */
import type { Color } from '../../ui/ansi.ts';
import { push, type Span } from './inline.ts';

const WORDS = /^(?:abstract|as|async|await|break|case|catch|class|const|continue|def|default|do|elif|else|end|enum|except|export|extends|false|finally|fn|for|from|func|function|if|impl|implements|import|in|interface|is|let|match|new|nil|None|not|null|of|or|and|package|private|protected|public|pub|raise|return|self|static|struct|super|switch|this|throw|true|True|False|try|type|undefined|use|var|void|while|with|yield)$/;
const SQL = /^(?:select|from|where|and|or|not|null|insert|into|values|update|set|delete|create|alter|drop|table|index|view|join|left|right|inner|outer|on|as|group|by|order|having|limit|offset|union|all|distinct|primary|key|references|default|begin|commit|rollback|case|when|then|else|end|in|is|exists)$/i;

/** What an earlier line left open: the mark that ends it, and the color until then. */
export interface Held { until: string; c: Color }

/** One line of code; a diff by its signs. `held` is what the line before left open, such as a comment over several lines. */
export function codeLine(line: string, lang: string, held?: Held): { spans: Span[]; held?: Held } {
  const one = (c: Color): { spans: Span[] } => ({ spans: line ? [{ t: line, c }] : [] });
  if (/^(diff|patch)$/i.test(lang)) return one(line.startsWith('+') ? 'green' : line.startsWith('-') ? 'red' : line.startsWith('@@') ? 'cyan' : 'gray');
  if (/^(md|markdown|txt|text|plain|csv|log|output)$/i.test(lang)) return one('gray');
  const sql = /^(sql|psql|mysql|postgres(ql)?|sqlite)$/i.test(lang);
  // A # starts a comment in some languages, -- in others and // in the rest.
  const hash = /^(sh|bash|zsh|shell|console|py|python|rb|ruby|ya?ml|toml|ini|env|dockerfile|make|makefile|ps1|powershell|r|perl|)$/i.test(lang);
  const dashes = sql || /^(lua|haskell|hs|elm)$/i.test(lang);
  const spans: Span[] = [];
  const put = (t: string, c: Color): void => { if (t) push(spans, { t, c }); };
  let from = 0;
  if (held) {
    const end = line.indexOf(held.until);
    if (end < 0) return { spans: line ? [{ t: line, c: held.c }] : [], held };
    from = end + held.until.length;
    put(line.slice(0, from), held.c);
  }
  const parts = /(\/\*|<!--|"""|''')|(\/\/.*$|(?<=^|\s)#.*$|--\s.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(`)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)/g;
  parts.lastIndex = from;
  let at = from;
  for (let m = parts.exec(line); m; m = parts.exec(line)) {
    put(line.slice(at, m.index), 'gray');
    at = m.index + m[0].length;
    const open: Held | undefined = m[1] === '/*' ? { until: '*/', c: 'darkgray' } : m[1] === '<!--' ? { until: '-->', c: 'darkgray' } : m[1] ? { until: m[1], c: 'green' }
      : m[4] && /^([jt]sx?|javascript|typescript|mjs|go)$/i.test(lang) ? { until: '`', c: 'green' } : undefined;
    if (open) {
      const end = line.indexOf(open.until, at);
      if (end < 0) { put(line.slice(m.index), open.c); return { spans, held: open }; }
      at = end + open.until.length;
      put(line.slice(m.index, at), open.c);
      parts.lastIndex = at;
      continue;
    }
    const note = m[2] !== undefined;
    // A mark that starts no comment in this language is code, and so is what follows it.
    if (note && !(m[2]!.startsWith('#') ? hash : m[2]!.startsWith('--') ? dashes : !hash && !sql)) {
      const mark = /^(#|--|\/\/)/.exec(m[2]!)![0];
      put(mark, 'gray');
      at = m.index + mark.length;
      parts.lastIndex = at;
      continue;
    }
    put(m[0], note ? 'darkgray' : m[3] !== undefined ? 'green' : m[5] !== undefined ? 'yellow' : m[6] !== undefined && (sql ? SQL : WORDS).test(m[0]) ? 'magenta' : 'gray');
  }
  put(line.slice(at), 'gray');
  return { spans };
}

export const code = (line: string, lang: string): Span[] => codeLine(line, lang).spans;
