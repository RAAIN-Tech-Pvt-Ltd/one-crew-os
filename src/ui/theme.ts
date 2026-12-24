/**
 * The colour theme: the terminal's own (`system`), or a dark or light one. A terminal's background is the terminal's, so
 * it is asked to change its colours (OSC 4, 10, 11); one that cannot ignores the request. The web's terminal obeys too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../core/paths.ts';
import { writeJsonAtomic } from '../core/state.ts';

export const THEMES = ['system', 'dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];

/** Background, text, then the sixteen colours. */
export const PALETTES: Record<'dark' | 'light', { background: string; foreground: string; colors: string[] }> = {
  dark: {
    background: '#0f1115', foreground: '#e6e6e6',
    colors: ['#1c1f26', '#f87171', '#4ade80', '#facc15', '#60a5fa', '#c084fc', '#22d3ee', '#d4d4d8', '#7c8190', '#fca5a5', '#86efac', '#fde047', '#93c5fd', '#d8b4fe', '#67e8f9', '#ffffff'],
  },
  light: {
    background: '#fbfbfa', foreground: '#1f2328',
    colors: ['#1f2328', '#b91c1c', '#15803d', '#854d0e', '#1d4ed8', '#7e22ce', '#0e7490', '#3f4650', '#6b7280', '#dc2626', '#166534', '#a16207', '#2563eb', '#9333ea', '#155e75', '#111111'],
  },
};

const osc = (body: string): string => `\u001b]${body}\u001b\\`;
const RESET = osc('110') + osc('111') + osc('104');

/** What to write so the terminal shows this theme; nothing for `system`, which leaves its colours alone. */
export function themeOn(theme: Theme): string {
  if (theme === 'system') return '';
  const p = PALETTES[theme];
  return osc(`10;${p.foreground}`) + osc(`11;${p.background}`) + p.colors.map((c, i) => osc(`4;${i};${c}`)).join('');
}

/** Gives the terminal its own colours back, if a theme changed them. */
export const themeOff = (theme: Theme): string => (theme === 'system' ? '' : RESET);

const file = (home: string): string => join(home, 'theme.json');

export function readTheme(home: string = dataHome()): Theme {
  try {
    const { theme } = JSON.parse(readFileSync(file(home), 'utf8')) as { theme?: string };
    return THEMES.find((t) => t === theme) ?? 'system';
  } catch {
    return 'system';
  }
}

export const saveTheme = (theme: Theme, home: string = dataHome()): void => writeJsonAtomic(file(home), { theme });

/** The theme a word asks for; with none, the next in turn. Null for a word that names no theme. */
export function nextTheme(current: Theme, word?: string): Theme | null {
  if (!word) return THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]!;
  return THEMES.find((t) => t === word.toLowerCase()) ?? null;
}
