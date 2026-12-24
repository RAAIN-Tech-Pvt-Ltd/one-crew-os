/**
 * The tab bar and mouse input of the terminal screens. Pure: the screen draws the bar and decides what a tab shows.
 * Every tab is also reachable by a typed command, so a terminal without a mouse loses nothing.
 */
import { tabLabel } from './strip.ts';

export interface Tab {
  id: string;
  title: string;
  badge?: string;
  /** A shorter name for a bar with little room. */
  short?: string;
  /** Tabs of one group stand together, with a dot between them and a line after the last. */
  group?: string;
}

/** The mark at the end of a bar that cannot hold every tab; a click on it names the rest. */
export const MORE_TAB = '+more';

export interface Bar {
  segments: { text: string; active: boolean }[];
  /** Columns each visible tab covers, 1 based and inclusive, as a mouse click reports them. */
  hits: { id: string; from: number; to: number; /** A dot follows, not a line: the next tab is of the same group. */ dot?: boolean }[];
  /** The tabs there was no room for. */
  rest: Tab[];
}

/** SGR mouse reporting on and off: button presses with coordinates beyond column 223. */
export const MOUSE_ON = '\u001b[?1000h\u001b[?1002h\u001b[?1006h';
export const MOUSE_OFF = '\u001b[?1006l\u001b[?1002l\u001b[?1000l';

/**
 * What to write to start reporting the mouse. Reporting takes the terminal's own text selection away; on Windows clicks
 * were not delivered anyway, so there it stays off unless ONECREW_MOUSE=1 asks for it.
 */
export const mouseStart = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string =>
  (env.ONECREW_MOUSE === '1' || (platform !== 'win32' && env.ONECREW_MOUSE !== '0') ? MOUSE_ON : '');

/**
 * The bar for a terminal this wide. Every tab is on it and keeps its place whichever one is open, so opening a tab
 * moves nothing. With less room the spacing tightens, then names shorten; only then are tabs left out, from the end,
 * behind a mark that lists them. The open tab is always shown.
 */
export function layoutBar(tabs: Tab[], active: string, width: number): Bar {
  // No numbers on the bar: beside a name such as Agents they read as a count.
  const label = (t: Tab, short: boolean) => `${short ? t.short ?? t.title : t.title}${t.badge ? ` ${t.badge}` : ''}`;
  const at = Math.max(0, tabs.findIndex((t) => t.id === active));
  const more = ' › ';
  const total = (list: Tab[], pad: number, short: boolean) => list.reduce((n, t) => n + label(t, short).length + pad * 2 + 1, 0);
  const [pad, short] = ([[2, false], [1, false], [1, true]] as const).find(([p, s]) => total(tabs, p, s) <= width) ?? [1, true];
  let shown = tabs;
  if (total(tabs, pad, short) > width) {
    const fits = (list: Tab[]) => total(list, pad, short) + more.length <= width;
    let count = tabs.length - 1;
    while (count > 1 && !fits(tabs.slice(0, count))) count--;
    shown = tabs.slice(0, count);
    if (at >= count) {
      const open = tabs[at]!;
      while (shown.length && !fits([...shown, open])) shown = shown.slice(0, -1);
      shown = [...shown, open];
    }
  }
  const segments: Bar['segments'] = [];
  const hits: Bar['hits'] = [];
  let column = 1;
  const add = (text: string, isActive: boolean, id?: string, dot?: boolean) => {
    const cut = text.slice(0, Math.max(0, width - column + 1));
    if (!cut) return;
    // The Inbox's id is the empty string, so only a missing id means there is nothing to click.
    if (id !== undefined) hits.push({ id, from: column, to: column + cut.length - 1, ...(dot ? { dot } : {}) });
    segments.push({ text: cut, active: isActive });
    column += cut.length;
  };
  shown.forEach((tab, i) => {
    const next = shown[i + 1];
    const dot = Boolean(tab.group && next?.group === tab.group);
    // Colour alone marks the open tab; without colour, brackets of the same width do.
    const open = tab === tabs[at];
    add(tabLabel(label(tab, short), open, undefined, pad), open, tab.id, dot);
    add(dot ? '·' : '│', false);
  });
  const rest = tabs.filter((t) => !shown.includes(t));
  if (rest.length) add(more, false, MORE_TAB);
  return { segments, hits, rest };
}

/** `button` 0 is the left button; 32 is a drag with it held. `release` marks the button coming up. */
export interface Click { button: number; x: number; y: number; release: boolean }

/**
 * Node's key decoder hands a mouse report over as its opening `ESC [ <` followed by single characters. This collects
 * them, so they never reach the prompt. `take` answers 'no' for ordinary input, 'more' while collecting, then the click.
 */
export function mouseReader(): { take: (str: string | undefined, sequence: string | undefined) => 'no' | 'more' | Click | null } {
  let buffer: string | null = null;
  return {
    take(str, sequence) {
      if (sequence === '\u001b[<') { buffer = ''; return 'more'; }
      if (buffer === null) return 'no';
      const ch = str ?? sequence ?? '';
      if (ch === 'M' || ch === 'm') {
        const m = /^(\d+);(\d+);(\d+)$/.exec(buffer);
        buffer = null;
        return m ? { button: Number(m[1]), x: Number(m[2]), y: Number(m[3]), release: ch === 'm' } : null;
      }
      if (!/^[\d;]$/.test(ch)) { buffer = null; return 'no'; }
      buffer += ch;
      return 'more';
    },
  };
}

type KeyInfo = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string };
type Deliver = (str: string | undefined, key: KeyInfo | undefined) => void;

/** A mouse report as the keys the deck's mouse reader takes: the `ESC [<` start, then one key per character. */
const sgrKeys = (deliver: Deliver, report: string): void => {
  deliver(undefined, { sequence: '\u001b[<' });
  for (const ch of report) deliver(ch, { sequence: ch });
};

/**
 * Keeps mouse reports and terminal answers out of the text being typed. A scroll or click arrives as `ESC [<65;12;44M`;
 * when the escape comes in one read and the rest in the next (Windows does this, and so does any busy computer), Node
 * reads a lone Esc and then ordinary characters, so "[<65;12;44M" landed in the input box. A lone Esc is held for a
 * moment: when a mouse report or a terminal answer follows, it is put back together (or dropped); otherwise the Esc
 * and what followed are passed on as they came. The older mouse form (`ESC [M` and three bytes) is read the same way.
 */
export function inputGuard(deliver: Deliver, o: { holdMs?: number; lateMs?: number; set?: (f: () => void, ms: number) => unknown; clear?: (t: unknown) => void } = {}): {
  take: Deliver;
  /** Gives back anything held, for when the deck stops reading keys. */
  flush: () => void;
} {
  const set = o.set ?? ((f, ms) => setTimeout(f, ms));
  const clear = o.clear ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let state: 'idle' | 'esc' | 'x10' = 'idle';
  /** Whether the held escape was already passed on (it waited too long), so only what follows is still held. */
  let escGiven = false;
  let held: [string | undefined, KeyInfo | undefined][] = [];
  let x10: number[] = [];
  let timer: unknown = null;
  const stop = () => { if (timer !== null) clear(timer); timer = null; };
  const giveBack = () => {
    stop();
    const was = state === 'esc' && !escGiven;
    const keys = held;
    state = 'idle'; held = []; escGiven = false;
    if (was) deliver(undefined, { name: 'escape', sequence: '\u001b' });
    for (const [str, key] of keys) deliver(str, key);
  };
  const wait = () => {
    stop();
    // Past the hold the Esc is a key of its own; a report that still follows soon after is kept out of the text.
    timer = set(() => {
      timer = null;
      if (state !== 'esc') return;
      if (!escGiven && !held.length) { escGiven = true; deliver(undefined, { name: 'escape', sequence: '\u001b' }); timer = set(() => { timer = null; if (state === 'esc') giveBack(); }, o.lateMs ?? 1000); return; }
      giveBack();
    }, o.holdMs ?? 150);
  };
  const take: Deliver = (str, key) => {
    if (state === 'x10') {
      x10.push((str ?? key?.sequence ?? ' ').charCodeAt(0));
      if (x10.length < 3) return;
      const [b = 32, x = 32, y = 32] = x10;
      state = 'idle'; x10 = [];
      const button = b - 32;
      // In this form every release is button 3; the wheel is 64 and 65 in both forms.
      const release = (button & 3) === 3 && button < 64;
      sgrKeys(deliver, `${release ? 0 : button};${x - 32};${y - 32}${release ? 'm' : 'M'}`);
      return;
    }
    if (state === 'idle') {
      if (key?.sequence === '\u001b[M') { state = 'x10'; x10 = []; return; }
      if (key?.name === 'escape' && key.sequence === '\u001b') { state = 'esc'; held = []; escGiven = false; wait(); return; }
      deliver(str, key);
      return;
    }
    held.push([str, key]);
    const text = held.map(([s, k]) => s ?? k?.sequence ?? '').join('');
    const sgr = /^\[<(\d+;\d+;\d+[Mm])$/.exec(text);
    if (sgr) { stop(); state = 'idle'; held = []; escGiven = false; sgrKeys(deliver, sgr[1]!); return; }
    // An answer the terminal sends to a question (device attributes, cursor position, window size): not typing.
    if (/^\[[?>]?[\d;]*[cRtny]$/.test(text)) { stop(); state = 'idle'; held = []; escGiven = false; return; }
    if (text === '[M') { stop(); state = 'x10'; x10 = []; held = []; escGiven = false; return; }
    if (/^\[(<[\d;]*|[?>]?[\d;]*)$/.test(text) && text.length < 24) { if (!escGiven) wait(); return; }
    giveBack();
  };
  return { take, flush: giveBack };
}

/** Alt+1..9 picks a tab; Ctrl+Left and Ctrl+Right move along. Returns the tab to show, or null for any other key. */
export function tabKey(ids: string[], active: string, key: { name?: string; ctrl?: boolean; meta?: boolean; sequence?: string } | undefined): string | null {
  const digit = key?.meta ? /^\u001b([1-9])$/.exec(key.sequence ?? '')?.[1] : undefined;
  if (digit) return ids[Number(digit) - 1] ?? null;
  if (!key?.ctrl || (key.name !== 'left' && key.name !== 'right')) return null;
  const at = Math.max(0, ids.indexOf(active));
  return ids[(at + (key.name === 'right' ? 1 : ids.length - 1)) % ids.length] ?? null;
}
