/**
 * The pure parts of the console and dash: line history and completion, redrawing only what changed, suggesting the
 * command that was meant, and batching output so a flood of log lines costs one write.
 */

export class LineEditor {
  private text = '';
  /** Where the next character goes, counted from the start of the text. */
  cursor = 0;
  private history: string[] = [];
  private at = 0;
  private draft = '';

  get buffer(): string { return this.text; }
  /** Replaces the text, with the cursor after it. */
  set buffer(text: string) { this.put(text, text.length); }

  /** Whether an earlier line is on show, recalled with the arrows. */
  get recalling(): boolean { return this.at < this.history.length && this.buffer === this.history[this.at]; }

  /** What was typed before in the place now open, oldest first; a recall in progress is left alone. */
  load(lines: readonly string[]): void {
    if (this.recalling) return;
    this.history = [...lines];
    this.at = this.history.length;
  }

  /** Puts text where the cursor is. */
  type(text: string): void { this.put(this.text.slice(0, this.cursor) + text + this.text.slice(this.cursor), this.cursor + text.length); }

  backspace(): void { const to = this.before(); this.put(this.text.slice(0, to) + this.text.slice(this.cursor), to); }
  /** Removes the character under the cursor. */
  del(): void { this.put(this.text.slice(0, this.cursor) + this.text.slice(this.after()), this.cursor); }

  left(): void { this.cursor = this.before(); }
  right(): void { this.cursor = this.after(); }
  /** To the start of this word, or of the one before. */
  wordLeft(): void { this.cursor = this.text.slice(0, this.cursor).replace(/\S+\s*$|\s+$/, '').length; }
  wordRight(): void { this.cursor += /^\s*\S*/.exec(this.text.slice(this.cursor))![0].length; }
  /** To the start and the end of the line the cursor is on. */
  home(): void { this.cursor = this.text.slice(0, this.cursor).lastIndexOf('\n') + 1; }
  end(): void { const at = this.text.indexOf('\n', this.cursor); this.cursor = at < 0 ? this.text.length : at; }
  dropWord(): void { const from = this.cursor; this.wordLeft(); this.put(this.text.slice(0, this.cursor) + this.text.slice(from), this.cursor); }
  /** Removes what stands before the cursor on its line. */
  dropLine(): void { const from = this.cursor; this.home(); this.put(this.text.slice(0, this.cursor) + this.text.slice(from), this.cursor); }

  private cleared = '';
  /** Empties the text; `yank` brings it back. */
  clear(): void { this.cleared = this.text; this.put('', 0); }
  yank(): void { if (this.cleared) this.type(this.cleared); }

  private put(text: string, cursor: number): void { this.text = text; this.cursor = cursor; }
  // A character of two code units, such as an emoji, is one step.
  private before(): number { return this.cursor - ([...this.text.slice(0, this.cursor)].at(-1)?.length ?? 0); }
  private after(): number { return this.cursor + ([...this.text.slice(this.cursor, this.cursor + 2)][0]?.length ?? 0); }

  /** Moves the cursor a line up or down in a text of several lines; false when it is on the first or last one. */
  private line(by: -1 | 1): boolean {
    const lines = this.text.split('\n'), above = this.text.slice(0, this.cursor).split('\n'), at = above.length - 1, to = lines[at + by];
    if (to === undefined) return false;
    this.cursor = lines.slice(0, at + by).reduce((n, l) => n + l.length + 1, 0) + Math.min(to.length, above[at]!.length);
    return true;
  }

  /** Returns the line and remembers it (once, when repeated). */
  submit(): string {
    const line = this.buffer;
    if (line.trim() && this.history.at(-1) !== line) this.history.push(line);
    if (this.history.length > 200) this.history.shift();
    this.at = this.history.length;
    this.buffer = '';
    return line;
  }

  up(): void {
    if (this.line(-1)) return;
    if (!this.at) return;
    if (this.at === this.history.length) this.draft = this.buffer;
    this.buffer = this.history[--this.at] as string;
  }

  down(): void {
    if (this.line(1)) return;
    if (this.at >= this.history.length) return;
    this.at++;
    this.buffer = this.at === this.history.length ? this.draft : (this.history[this.at] as string);
  }

  /** Completes the last word; returns the candidates when there is more than one. */
  complete(commands: string[], names: string[]): string[] {
    const words = this.buffer.split(' ');
    const last = words[words.length - 1] ?? '';
    const pool = words.length <= 1 ? commands : names;
    const hits = [...new Set(pool)].filter((x) => x.startsWith(last)).sort();
    if (!hits.length) return [];
    if (hits.length === 1) {
      words[words.length - 1] = `${hits[0]} `;
      this.buffer = words.join(' ');
      return [];
    }
    let common = hits[0] as string;
    for (const h of hits) while (!h.startsWith(common)) common = common.slice(0, -1);
    words[words.length - 1] = common;
    this.buffer = words.join(' ');
    return hits;
  }
}

/** The terminal writes that turn `previous` into `next`: only rows that differ. A different height repaints all. */
export function frameDiff(previous: string[] | null, next: string[]): string {
  const all = !previous || previous.length !== next.length;
  let out = '';
  for (let i = 0; i < next.length; i++) if (all || previous[i] !== next[i]) out += `\u001b[${i + 1};1H${next[i]}`;
  return out;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min((next[j - 1] as number) + 1, (row[j] as number) + 1, (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

/** The closest known word, when it is close enough to have been a typing mistake. */
export function suggest(word: string, known: string[]): string | null {
  const best = known.map((k) => ({ k, d: distance(word, k) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(1, Math.floor(word.length / 3)) ? best.k : null;
}

export interface Batcher {
  push: (line: string) => void;
  flush: () => void;
}

/**
 * Collects lines for `delayMs` and writes them together. A burst longer than `max` keeps the newest lines and says
 * how many were not shown (they are still in the log file).
 */
export function createBatcher(write: (lines: string[]) => void, delayMs = 30, max = 400): Batcher {
  let pending: string[] = [];
  let skipped = 0;
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!pending.length) return;
    const lines = skipped ? [`... ${skipped} lines not shown here (logs <name> shows them)`, ...pending] : pending;
    pending = [];
    skipped = 0;
    write(lines);
  };
  return {
    push: (line) => {
      pending.push(line);
      if (pending.length > max) { pending.shift(); skipped++; }
      timer = timer ?? setTimeout(flush, delayMs);
    },
    flush,
  };
}
