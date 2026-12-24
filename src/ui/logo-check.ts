/**
 * `onecrew logo`: shows what this terminal says it can draw, then draws the logo both ways, so a wrong-looking logo
 * can be traced to the terminal or to the drawing.
 */
import { SIXELS } from './brand-data.ts';
import { MARK_ROWS, markCell } from './mark.ts';
import { graphicsOnce, pickImage } from './sixel.ts';

export async function logoCheck(out: (t: string) => void = (t) => process.stdout.write(`${t}\n`)): Promise<void> {
  const g = await graphicsOnce();
  out(`this terminal ${g.sixel ? 'says it draws images (Sixel)' : 'does not say it draws images (Sixel)'}; cell ${g.cell.width} by ${g.cell.height} pixels`);
  out('the logo in text, used where images cannot be drawn:');
  for (let i = 0; i < MARK_ROWS; i++) { const m = markCell(i); out(`  ${m.ansi ?? m.t}`); }
  out('the logo as an image (force it everywhere with ONECREW_LOGO=image, never with ONECREW_LOGO=text):');
  out(pickImage(SIXELS, { width: g.cell.width, height: g.cell.height * 2 }).image);
}
