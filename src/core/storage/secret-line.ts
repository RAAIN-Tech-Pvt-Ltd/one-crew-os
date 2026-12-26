/** Reads a secret from a pipe, or from the terminal without showing it. */
export async function secretLine(): Promise<string> {
  const input = process.stdin;
  let text = '';
  if (!input.isTTY) { for await (const part of input) text += String(part); return text.trim(); }
  process.stdout.write('Type or paste it, then press Enter (it is not shown): ');
  input.setRawMode(true);
  try {
    for await (const part of input) {
      const s = String(part), end = s.search(/[\r\n\u0003\u0004]/);
      if (end >= 0) { if (s[end] === '\u0003') throw new Error('nothing was kept'); text += s.slice(0, end); break; }
      // Backspace takes the last character back.
      for (const c of s) text = c === '\u007f' || c === '\b' ? text.slice(0, -1) : text + c;
    }
  } finally { input.setRawMode(false); process.stdout.write('\n'); }
  return text.trim();
}
