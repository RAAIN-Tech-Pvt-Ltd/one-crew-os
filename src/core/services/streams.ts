/**
 * One project's output, split by service. Compose prints `name  | text` and Foreman or Honcho print
 * `12:00:00 name.1 | text`; a line with neither belongs to no service and is shown only in the merged view.
 */
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const PREFIX = /^(?:\d{1,2}:\d{2}:\d{2}\s+)?([A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\.\d+)?\s+\|\s?/;

/** The service a line names, or undefined. Only the given names count, so ordinary text with a bar is never misread. */
export function serviceOf(line: string, names: readonly string[]): string | undefined {
  const m = PREFIX.exec(line.replace(ANSI, ''));
  return m && names.includes(m[1]!) ? m[1] : undefined;
}

/** The lines of one service (prefix kept, so the line reads as it was printed), or all of them for `undefined`. */
export function linesOf(lines: readonly string[], service: string | undefined, names: readonly string[]): string[] {
  return service === undefined ? [...lines] : lines.filter((l) => serviceOf(l, names) === service);
}

/** `project/service` as typed to `logs`; a name with no slash is the whole project. */
export function splitTarget(target: string): { project: string; service?: string } {
  const i = target.indexOf('/');
  return i < 0 ? { project: target } : { project: target.slice(0, i), service: target.slice(i + 1) };
}
