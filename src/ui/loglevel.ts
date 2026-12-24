/** The colour of one line of a program's output, by what it reports. A line that says nothing of the kind stays quiet. */
import type { Color } from './ansi.ts';

/** "0 errors" and "no warnings" are good news, not an error or a warning. */
const NONE = /\b(0|no) (errors?|warnings?|failures?|failed)\b/gi;

export function levelColor(text: string): Color {
  const line = text.replace(NONE, '');
  if (/\b(error|errors|err!?|fatal|failed|failure|exception|panic|critical|unhandled|uncaught)\b|\w+(Error|Exception)\b|[✗✖]|^\s+at .+:\d+/i.test(line)) return 'red';
  if (/\b(warn|warning|warnings|deprecated)\b|⚠/i.test(line)) return 'yellow';
  if (line !== text || /\b(success|successful|successfully|ready|listening|compiled|passed)\b|[✓✔]/i.test(line)) return 'green';
  if (/\b(info|notice)\b/i.test(line)) return 'cyan';
  return 'darkgray';
}
