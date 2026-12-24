/**
 * Whether this terminal draws Sixel images, and how many pixels its cells are, asked of the terminal itself. Anything
 * unsure is a no: an image a terminal cannot draw appears as a screen of noise. ONECREW_LOGO=image or =text decides
 * without asking.
 */
export interface Graphics { sixel: boolean; cell: { width: number; height: number }; /** The web page lays the real logo over the cells itself. */ page?: boolean }

/**
 * The control sequence the web page listens for: draw the logo at this row and column, with dot `lit` lit (-1 for none).
 * The place travels in the sequence because Windows' pseudo-terminal passes it on ahead of the cursor moves around it.
 */
export const PAGE_OSC = 7771;
export const PAGE_COLUMNS = 6;
export const pageMark = (row: number, column: number, lit = -1): string => `\u001b]${PAGE_OSC};${row};${column};${lit}\u0007`;

const ASSUMED = { width: 9, height: 20 };
const NONE: Graphics = { sixel: false, cell: ASSUMED };

/** Reads the two replies: `ESC[6;<height>;<width>t` for the cell, and `ESC[?<class>;<features>c`, where 4 is Sixel. */
export function readReply(text: string): Graphics | null {
  const attributes = /\u001b\[\?([\d;]+)c/.exec(text);
  if (!attributes) return null;
  const size = /\u001b\[6;(\d+);(\d+)t/.exec(text);
  const cell = size && Number(size[1]) > 4 && Number(size[2]) > 2 ? { height: Number(size[1]), width: Number(size[2]) } : ASSUMED;
  return { sixel: attributes[1]!.split(';').slice(1).includes('4'), cell };
}

/** Must be called before anything reads keys, or the terminal's answer is taken for typing. */
let asked: Promise<Graphics> | null = null;
/** The terminal is asked once; the loading screen and the deck share the answer. */
export function graphicsOnce(): Promise<Graphics> {
  asked ??= (async () => {
    // A reload hands over what the first start learned, so the second looks exactly like it.
    const known = handedOver(process.env.ONECREW_GRAPHICS);
    if (known) return known;
    const raw = process.stdin.isTTY ? process.stdin.isRaw : false;
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    const g = await askGraphics();
    if (process.stdin.isTTY) process.stdin.setRawMode(raw);
    process.stdin.pause();
    return g;
  })();
  return asked;
}

export const handOver = (g: Graphics): string => `${g.page ? 'p' : g.sixel ? 1 : 0}:${g.cell.width}x${g.cell.height}`;
export function handedOver(text: string | undefined): Graphics | null {
  const m = /^([01p]):(\d+)x(\d+)$/.exec(text ?? '');
  return m ? { sixel: m[1] === '1', cell: { width: Number(m[2]), height: Number(m[3]) }, ...(m[1] === 'p' ? { page: true } : {}) } : null;
}

export function askGraphics(env: NodeJS.ProcessEnv = process.env, stdin: NodeJS.ReadStream = process.stdin, stdout: NodeJS.WriteStream = process.stdout, waitMs = 2000): Promise<Graphics> {
  if (env.ONECREW_LOGO === 'image') return Promise.resolve({ sixel: true, cell: ASSUMED });
  if (env.ONECREW_LOGO === 'text' || env.ONECREW_LOGO === 'blocks' || env.NO_COLOR || !stdin.isTTY || !stdout.isTTY) return Promise.resolve(NONE);
  return new Promise((done) => {
    let answer = '';
    const finish = (g: Graphics) => { clearTimeout(timer); stdin.off('data', read); done(g); };
    const read = (chunk: Buffer) => {
      answer += chunk.toString('latin1');
      const g = readReply(answer);
      if (g) finish(g);
    };
    const timer = setTimeout(() => finish(NONE), waitMs);
    stdin.on('data', read);
    stdin.resume();
    stdout.write('\u001b[16t\u001b[c');
  });
}

/** A terminal that answers late must not have its answer typed into the prompt. True while swallowing one. */
export function replyFilter(): (str: string | undefined, sequence: string | undefined) => boolean {
  let inside = false;
  return (str, sequence) => {
    if (sequence === '\u001b[?' || sequence === '\u001b[6;') { inside = true; return true; }
    if (!inside) return false;
    const ch = str ?? sequence ?? '';
    if (/[ct]/.test(ch)) { inside = false; return true; }
    if (/^[\d;]+$/.test(ch)) return true;
    inside = false;
    return false;
  };
}

/** The largest image that stays within three rows, and the cells it covers across. */
export function pickImage<T>(images: Readonly<Record<number, T>>, cell: Graphics['cell']): { image: T; columns: number; rows: number; side: number } {
  const sides = Object.keys(images).map(Number).sort((a, b) => a - b);
  const side = sides.filter((n) => n <= cell.height * 3).at(-1) ?? sides[0]!;
  return { image: images[side]!, columns: Math.ceil(side / cell.width), rows: Math.ceil(side / cell.height), side };
}
