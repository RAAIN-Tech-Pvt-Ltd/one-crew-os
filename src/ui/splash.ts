/**
 * The loading screen shown while the product opens: the logo, whose dots light in turn, the name and a turning mark,
 * until the first screen is ready.
 */
import { paint } from './ansi.ts';
import { COMPANY, PRODUCT, TAGLINE } from './brand.ts';
import { MARK_ROWS, markCell } from './mark.ts';
import { SIXELS, SIXELS_LIT } from './brand-data.ts';
import { PAGE_COLUMNS, pageMark, pickImage, type Graphics } from './sixel.ts';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** Which dot is lit at this frame: each in turn, top to bottom, then none for a beat. Three frames a step. */
export const litAt = (frame: number): number => Math.floor(frame / 3) % (MARK_ROWS + 1);

/** Returns the way to take it down; safe to call more than once. `still` draws one frame and runs no timer. */
export function splash(stdout: NodeJS.WriteStream = process.stdout, graphics: Graphics | null = null, still = false): () => void {
  if (!stdout.isTTY) return () => undefined;
  // The real logo where the terminal draws images; its drawing in text elsewhere.
  const picture = graphics?.sixel ? pickImage(SIXELS, { width: graphics.cell.width, height: graphics.cell.height * 2 }) : null;
  const page = Boolean(graphics?.page);
  const logoRows = picture && graphics ? Math.ceil(picture.side / graphics.cell.height) : MARK_ROWS;
  // The logo with the name right under it, then the tagline, the progress and the company a blank row apart, centred as one block.
  const height = logoRows + (COMPANY ? 7 : 5);
  const top = () => Math.max(1, Math.floor(((stdout.rows ?? 24) - height) / 2) + 1);
  const name = () => top() + logoRows;
  const column = (width: number) => Math.max(1, Math.floor(((stdout.columns ?? 80) - width) / 2) + 1);
  let frame = 0;
  // The light moves the same way in the image and in its drawing in text; a still screen has no light.
  const lit = (): number => (still ? MARK_ROWS : litAt(frame));
  const image = (): string => (picture ? SIXELS_LIT[picture.side]?.[lit()] ?? picture.image : '');
  const text = () => Array.from({ length: MARK_ROWS }, (_, i) => { const m = markCell(i, lit()); return at(top() + i, m.t, m.ansi ?? m.t); }).join('');
  // On the web page the cells are left blank and the page draws the logo over them.
  const onPage = () => pageMark(top(), column(PAGE_COLUMNS), lit() < MARK_ROWS ? lit() : -1);
  const logo = () => (page ? onPage() : picture ? `\u001b[${top()};${column(picture.columns)}H${image()}` : text());
  const at = (row: number, text: string, shown: string) => `\u001b[${row};1H\u001b[2K\u001b[${row};${column(text.length)}H${shown}`;
  const size = () => `${stdout.columns}x${stdout.rows}`;
  let drawn = '';
  let shownLight = -1;
  const draw = () => {
    const loading = `${FRAMES[frame % FRAMES.length]}  opening your workspace`;
    const resized = size() !== drawn;
    drawn = size();
    const row = name();
    // The logo is sent again only when its light moves or the window changes size, not on every turn of the mark.
    // On the web page it is a few bytes, sent every turn, so a clear that arrives after it cannot leave it hidden.
    const relight = page || resized || lit() !== shownLight;
    shownLight = lit();
    stdout.write((resized ? '\u001b[2J' : '') + (relight ? logo() : '') + at(row, PRODUCT, paint(PRODUCT, 'green')) + at(row + 2, TAGLINE, paint(TAGLINE, 'gray')) + at(row + 4, loading, paint(loading, 'cyan')) + (COMPANY ? at(row + 6, `by ${COMPANY}`, paint(`by ${COMPANY}`, 'darkgray')) : ''));
    frame++;
  };
  stdout.write('\u001b[?1049h\u001b[2J\u001b[?25l');
  draw();
  const timer = still ? undefined : setInterval(draw, 90);
  let up = true;
  return () => {
    if (!up) return;
    up = false;
    clearInterval(timer);
    stdout.write('\u001b[2J\u001b[?25h\u001b[?1049l');
  };
}
