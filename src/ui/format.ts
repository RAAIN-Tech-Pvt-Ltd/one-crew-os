import type { EntryView, ProjectView, StatusView } from '../core/protocol.ts';
import { colorFor, displayWidth, paint } from './ansi.ts';
import type { Color } from './ansi.ts';

export interface Line {
  text: string;
  color: Color;
}

export function age(since: number | null, now = Date.now()): string {
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${s}s`;
}

export function colorOf(status: StatusView, name: string): Color {
  const base = name.split(':')[0] ?? name;
  const i = status.projects.findIndex((p) => p.name === base);
  return i >= 0 ? colorFor(i) : 'white';
}

export function stateText(e: EntryView | undefined): string {
  if (!e || e.state === 'idle') return 'stopped';
  const pid = e.childPid ?? e.pid;
  switch (e.state) {
    case 'running':
      return `RUNNING pid ${pid} ${age(e.startedAt)}${e.owned ? '' : ' (adopted)'}${e.verified ? '' : ' (unverified)'}`;
    case 'exited':
      return e.exitCode === null ? 'EXITED (code unknown)' : `EXITED code ${e.exitCode}`;
    case 'stopped':
      return 'stopped';
    case 'lost':
      return 'LOST (state unknown)';
  }
}

export function gitLine(s: StatusView): string {
  const g = s.git;
  return `git: ${g.branch}   ahead ${g.ahead}   behind ${g.behind}   ${g.total} changed`;
}

export function reposLines(s: StatusView): Line[] {
  return s.repos.map((r) => ({
    text: `${r.role.padEnd(9)} ${r.git ? `${r.git.branch.padEnd(14)} ahead ${r.git.ahead} behind ${r.git.behind} ${r.git.total} changed` : 'missing  '}  ${r.path}`,
    color: r.git ? 'cyan' : 'red',
  }));
}

/** One project card: state, git changes, last output, what to type. */
export function card(s: StatusView, p: ProjectView, tasks: string[] | null, withLast: boolean): Line[] {
  const e = s.entries.find((x) => x.name === p.name);
  const running = e?.state === 'running';
  const muted = e?.muted ? ' (output muted)' : '';
  const lines: Line[] = [{ text: `${p.name.padEnd(13)}${stateText(e)}${muted}   git: ${p.gitChanged} changed${p.kind === 'scripts' ? '   [scripts]' : ''}`, color: colorOf(s, p.name) }];
  if (e?.note) lines.push({ text: `  note:   ${e.note}`, color: 'yellow' });
  if (withLast) lines.push({ text: `  last:   ${e?.tail.at(-1) ?? '(no output yet)'}`, color: 'darkgray' });
  const manage = running ? [`stop ${p.name}`, `restart ${p.name}`, `rebuild ${p.name}`, `logs ${p.name}`] : [`start ${p.name}`, `rebuild ${p.name}`];
  if (running && p.reload) manage.push(`reload ${p.name}`, `reload ${p.name} full`);
  lines.push({ text: `  manage: ${manage.join(' | ')}`, color: 'gray' });
  if (tasks?.length) lines.push({ text: `  tasks:  ${tasks.join(' ')}   (task ${p.name} <name>)`, color: 'gray' });
  return lines;
}

export function jobLines(s: StatusView): Line[] {
  return s.entries
    .filter((e) => e.kind === 'job')
    .map((e) => ({ text: `${e.name.padEnd(22)}${e.state === 'running' ? `running ${age(e.startedAt)}` : stateText(e).toLowerCase()}   (logs ${e.name})`, color: colorOf(s, e.name) }));
}

export function render(lines: Line[]): string {
  return lines.map((l) => paint(l.text, l.color)).join('\n');
}

export function table(rows: string[][], header?: string[]): string {
  const all = header ? [header, ...rows] : rows;
  const widths = all.reduce<number[]>((w, r) => r.map((c, i) => Math.max(w[i] ?? 0, c.length)), []);
  const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ').trimEnd();
  const out = all.map(fmt);
  if (header) out.splice(1, 0, widths.map((w) => '-'.repeat(w)).join('  '));
  return out.join('\n');
}

export function cell(raw: string, width: number): string {
  // Colour codes, tabs and carriage returns in a program's output would shift or wrap the screen drawn around it.
  const text = raw.replace(/\u001b\[[\d;?]*[ -\/]*[@-~]/g, '').replace(/\t/g, '  ').replace(/[\u0000-\u001f\u007f]/g, '');
  const wide = displayWidth(text);
  if (wide <= width) return text + ' '.repeat(width - wide);
  // Wide characters take two columns, so the cut counts columns, not characters.
  let kept = '';
  let used = 0;
  for (const ch of text) {
    const w = displayWidth(ch);
    if (used + w > width - 1) break;
    kept += ch;
    used += w;
  }
  return width > 0 ? kept + '…' + ' '.repeat(Math.max(0, width - 1 - used)) : '';
}
