/**
 * The question an agent waits on, as a card above the message box. One key answers it while nothing is typed; the same
 * words typed answer it too. What a card offers is what the core accepts: a high risk is never allowed for good.
 */
import { readFileSync } from 'node:fs';
import type { Color } from '../../ui/ansi.ts';
import { askFile } from './permit.ts';
import type { PaneSession, PaneStore } from './sessions.ts';

export interface Question { tool: string; detail: string; tier?: string; /** What is known about the risk. */ notes: string[]; kind: 'tool' | 'handover' }
export type CardKey = 'y' | 'a' | 'n' | 'm' | 'd';
export interface CardButton { key: CardKey; label: string; from: number; to: number }
export interface Card { rows: { text: string; color: Color }[]; /** The row the buttons are on, from 0, and where each is, from 1. */ buttonRow: number; buttons: CardButton[] }

/** How long a card is on screen before a key answers it, so a letter being typed as it appears is not an answer. */
export const CARD_SETTLES_MS = 800;

/** The answer each key gives; `d` shows the details. */
export const CARD_ANSWERS: Record<Exclude<CardKey, 'd'>, string> = { y: 'yes', a: 'always', n: 'no', m: 'modify' };

/** What a session waits to be told, or null. */
export function questionOf(store: PaneStore, session: PaneSession): Question | null {
  try {
    const q = JSON.parse(readFileSync(askFile(store, session.id), 'utf8')) as { tool: string; detail?: string; tier?: string };
    const lines = store.transcript(session.id);
    const at = lines.map((l) => l.startsWith('? ')).lastIndexOf(true);
    const notes = at < 0 ? [] : lines.slice(at + 1).filter((l) => l.startsWith('  ') && !/^ {2}(type {2}|answered: )/.test(l)).map((l) => l.trim());
    return { tool: q.tool, detail: q.detail ?? '', ...(q.tier ? { tier: q.tier } : {}), notes, kind: 'tool' };
  } catch { /* nothing is asked */ }
  const h = session.handover;
  if (h && !h.agreed) return { tool: `Hand this task to ${h.to.account}?`, detail: h.request.split('\n')[0]!, notes: [h.why], kind: 'handover' };
  return null;
}

const keysOf = (q: Question): [CardKey, string][] => (q.kind === 'handover'
  ? [['y', 'Hand over'], ['n', 'Keep it here'], ['d', 'Details']]
  : [['y', 'Allow'], ...(q.tier === 'high' ? [] : [['a', 'Always'] as [CardKey, string]]), ['n', 'Refuse'], ['m', 'Another way'], ['d', 'Details']]);

/** Whether a key is offered for this question. */
export const offers = (q: Question, key: string | undefined): key is CardKey => keysOf(q).some(([k]) => k === key);

const cut = (t: string, w: number): string => (t.length > w ? `${t.slice(0, Math.max(0, w - 1))}…` : t);

export function drawCard(q: Question, width: number, detailed: boolean): Card {
  const inner = Math.max(24, width - 2);
  const color: Color = q.tier === 'high' ? 'red' : 'yellow';
  const title = cut(` ${q.kind === 'handover' ? 'Another agent suits this' : 'Needs your answer'}${q.tier ? ` · ${q.tier} risk` : ''} `, inner - 2);
  const row = (text: string, c: Color = 'gray') => ({ text: `│ ${cut(text, inner - 2).padEnd(inner - 2)} │`, color: c });
  let at = 3;
  const buttons: CardButton[] = [];
  let line = '';
  // At a narrow width the gaps close, then the words give way; the keys stay.
  const words = keysOf(q).reduce((n, [, l]) => n + l.length + 4, 0);
  const last = keysOf(q).length - 1;
  const wide = words + last <= inner - 2;
  const gap = !wide || words + last * 2 <= inner - 2 ? 2 : 1;
  for (const [key, label] of keysOf(q)) {
    const t = wide ? `[${key.toUpperCase()}] ${key === 'd' && detailed ? 'Less' : label}` : `[${key.toUpperCase()}]`;
    buttons.push({ key, label, from: at, to: at + t.length - 1 });
    line += t + ' '.repeat(gap);
    at += t.length + gap;
  }
  const body = [
    row(`${q.tool}${q.kind === 'tool' && q.detail ? `  ${q.detail}` : ''}`),
    ...(detailed ? [...(q.kind === 'handover' ? [row(q.detail)] : []), ...q.notes.slice(0, 8).map((n) => row(n, 'darkgray'))] : []),
  ];
  return {
    buttonRow: body.length + 1,
    buttons,
    rows: [{ text: `╭─${title}${'─'.repeat(Math.max(0, inner - title.length - 1))}╮`, color }, ...body, row(line.trimEnd(), color), { text: `╰${'─'.repeat(inner)}╯`, color }],
  };
}
