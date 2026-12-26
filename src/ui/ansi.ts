const ESC = '\u001b';
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** Printable width: ANSI codes take none, combining marks none, East Asian wide characters two. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of stripAnsi(text)) {
    const c = ch.codePointAt(0) ?? 0;
    if (c === 0x200d || (c >= 0x0300 && c <= 0x036f) || (c >= 0xfe00 && c <= 0xfe0f)) continue;
    width += isWide(c) ? 2 : 1;
  }
  return width;
}

function isWide(c: number): boolean {
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60)
    || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1f64f) || (c >= 0x1f900 && c <= 0x1f9ff)
    || (c >= 0x20000 && c <= 0x3fffd);
}

export type Color = 'cyan' | 'green' | 'yellow' | 'magenta' | 'blue' | 'red' | 'gray' | 'white' | 'darkgray';

/** Plain text takes the terminal's own text colour (39): its white (37) cannot be read on a light background. */
const CODES: Record<Color, string> = {
  cyan: '36', green: '32', yellow: '33', magenta: '35', blue: '34', red: '31', white: '39', gray: '39', darkgray: '90',
};

export const PALETTE: Color[] = ['cyan', 'green', 'yellow', 'magenta', 'blue'];

export function colorEnabled(env: NodeJS.ProcessEnv = process.env, isTTY = Boolean(process.stdout.isTTY)): boolean {
  if (env.NO_COLOR) return false;
  return isTTY;
}

let useColor = colorEnabled();
export function setColor(on: boolean): void {
  useColor = on;
}

export const coloring = (): boolean => useColor;

export function paint(text: string, color: Color): string {
  return useColor ? `${ESC}[${CODES[color]}m${text}${ESC}[0m` : text;
}

export function colorFor(index: number): Color {
  return PALETTE[((index % PALETTE.length) + PALETTE.length) % PALETTE.length] as Color;
}
