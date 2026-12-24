/**
 * The pure parts of the console and dash: line history and completion, redrawing only what changed, suggesting the
 * command that was meant, and batching output so a flood of log lines costs one write.
 */

export class LineEditor {
  buffer = '';
  private history: string[] = [];
  private at = 0;
  private draft = '';

  /** Whether an earlier line is on show, recalled with the arrows. */
  get recalling(): boolean { return this.at < this.history.length && this.buffer === this.history[this.at]; }

  /** What was typed before in the place now open, oldest first; a recall in progress is left alone. */
  load(lines: readonly string[]): void {
    if (this.recalling) return;
    this.history = [...lines];
    this.at = this.history.length;
  }

  type(text: string): void {
    this.buffer += text;
  }

  backspace(): void {
    this.buffer = this.buffer.slice(0, -1);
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
    if (!this.at) return;
    if (this.at === this.history.length) this.draft = this.buffer;
    this.buffer = this.history[--this.at] as string;
  }

  down(): void {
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
