/**
 * Arguments a person gave, added to a command line that a shell reads. They are data: nothing in one starts another
 * command or is replaced by a variable. Where the shell is cmd.exe, `%NAME%` is still replaced, which it always is.
 */
export function shellWords(words: readonly string[], platform: NodeJS.Platform = process.platform): string {
  return words.map((w) => {
    if (/^[\w@%+=:,./-]+$/.test(w)) return w;
    if (platform !== 'win32') return `'${w.replace(/'/g, `'\\''`)}'`;
    return /^[\w@%+=:,./\\-]+$/.test(w) ? w : JSON.stringify(w);
  }).join(' ');
}
