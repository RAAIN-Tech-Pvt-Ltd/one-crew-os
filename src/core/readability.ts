/**
 * How hard a piece of screen text is to read, as a school grade (Flesch-Kincaid). Used by tests to keep the words a
 * first-time person reads plain. Commands, paths, numbers and option lists are not words to read, so they are left out.
 */

/** Syllables in one English word, counted from its vowel groups; close enough for a grade, not for a dictionary. */
export function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const trimmed = w.replace(/(?:[^laeiouy]es|[^laeiouy]ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  return Math.max(1, trimmed.match(/[aeiouy]{1,2}/g)?.length ?? 1);
}

/** The words a person reads: no commands in backticks, flags, paths, addresses, placeholders or numbers. */
export function readableWords(sentence: string): string[] {
  return sentence
    .replace(/`[^`]*`/g, ' ')
    .replace(/<[^>]*>|\[[^\]]*\]|\([^)]*=[^)]*\)/g, ' ')
    .split(/\s+/)
    .filter((t) => /[a-z]/i.test(t) && !/[/\\@:=_]|^-|\.\w|\d/.test(t))
    .map((t) => t.replace(/[^a-z'-]/gi, ''))
    .filter(Boolean);
}

/** Text split into sentences at . ! ? and at line ends. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?:])\s+|\n+/).map((s) => s.trim()).filter((s) => readableWords(s).length > 0);
}

/** The Flesch-Kincaid grade of a text; 0 for a text with no words to read. */
export function grade(text: string): number {
  const all = sentences(text);
  const words = all.flatMap(readableWords);
  if (!words.length) return 0;
  const sy = words.reduce((n, w) => n + syllables(w), 0);
  return 0.39 * (words.length / all.length) + 11.8 * (sy / words.length) - 15.59;
}
