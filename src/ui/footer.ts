/**
 * The line under each screen: what to type next here, in a few words, changing with what the screen shows (issue 36).
 * Pure, so each case is tested without drawing a deck.
 */
import type { StatusView } from '../core/protocol.ts';
import { failed, fixLine, hintsFor } from './hints.ts';

export interface FooterPlace {
  /** The open screen: null on the Inbox, a project's name on its own screen, or another screen's id. */
  open: string | null;
  /** The open screen has parts (sub-tabs) of its own. */
  parts: boolean;
  git: boolean;
  /** The open screen lists things: the arrows choose one, and its row of keys is drawn above. */
  list?: boolean;
}

const join = (...bits: string[]): string => bits.filter(Boolean).join('  ·  ');

export function footerLine(s: Pick<StatusView, 'projects' | 'entries'>, place: FooterPlace): string {
  const { open } = place;
  if (place.list) return join('↑ ↓ choose', '/ finds', '? every key', 'Esc goes back');
  if (place.parts) return join('Click a part, or Alt+← and Alt+→', 'type its command to run it again', 'Esc goes back');
  if (place.git) return join('Type git status, commit, pull, push or pr', 'Esc goes back');
  const project = open ? s.projects.find((p) => p.name === open) : undefined;
  if (project) {
    const e = s.entries.find((x) => x.name === project.name);
    if (failed(e)) return join(`It stopped. Try: ${fixLine(hintsFor(e))}`, 'Esc goes back');
    if (e?.state === 'running') return join('stop, restart or logs', '!<command> runs in its folder', 'Esc goes back');
    return join('start runs it', '!<command> runs in its folder', 'Esc goes back');
  }
  if (open) return join('help lists the commands', 'Esc goes back');
  if (!s.projects.length) return join('No projects yet: setup finds them', 'help lists the commands', 'Esc leaves');
  const broken = s.projects.find((p) => failed(s.entries.find((x) => x.name === p.name)));
  if (broken) return join(`${broken.name} stopped. Try: ${fixLine(hintsFor(s.entries.find((x) => x.name === broken.name), broken.name))}`, 'Esc leaves');
  if (!s.entries.some((e) => e.state === 'running')) return join(`start ${s.projects[0]!.name} runs it`, 'type a project\'s name to open it', 'help', 'Esc leaves');
  return join('Type a project\'s name to open it', 'help lists the commands', 'Esc leaves');
}
