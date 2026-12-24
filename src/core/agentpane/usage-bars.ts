/**
 * A limit as the programs' own screens draw it: its name, a bar, and when it resets. Their commands print one limit to
 * a line; every other line is shown as it came.
 */
const LIMIT = /^\s*(.{1,60}?):\s*(\d+(?:\.\d+)?)% used(?:\s*·\s*resets\s+(.+))?\s*$/;
const CELLS = 40;

export function usageBars(lines: readonly string[]): string[] {
  return lines.flatMap((line) => {
    const found = LIMIT.exec(line);
    if (!found) return [line];
    const [, name, percent, resets] = found;
    const filled = Math.min(CELLS, Math.round((Number(percent) / 100) * CELLS));
    return ['', name!, `${'█'.repeat(filled)}${'░'.repeat(CELLS - filled)}  ${percent}% used`, ...(resets ? [`Resets ${resets}`] : [])];
  });
}
