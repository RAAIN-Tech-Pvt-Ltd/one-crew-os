/** What a person may change about a session between requests, for the terminal's /model, /thinking, /mode and edits, and for the page. */
import { SESSION_MODES, type PaneSession, type SessionMode } from './sessions.ts';

export const EFFORTS = ['low', 'medium', 'high'] as const;
export interface SessionChange { edits?: boolean; /** A model's name, `auto` for the one each kind of work names, or `default` for the account's own. */ model?: string; effort?: string; mode?: string; allow?: string }

/** A tool's name, or a tool with what it may be used on, as `Bash(npm test)`. */
export const ALLOWABLE = /^[A-Za-z]\w*(\(.*\))?$/;

/** The session with a change made to it; anything that is not one of the choices is refused. */
export function changed(session: PaneSession, c: SessionChange): PaneSession {
  let s = { ...session };
  if (c.edits !== undefined) s.edits = c.edits;
  if (c.model !== undefined) {
    if (!/^[\w.:/@[\]-]{1,100}$/.test(c.model)) throw new Error(`"${c.model}" is not a model's name`);
    s = { ...s, model: undefined, routed: undefined, kinds: undefined, activeModel: undefined };
    if (c.model === 'auto') { if (s.mode === 'pinned') s.mode = undefined; } else if (c.model === 'default') s.mode = 'pinned'; else s.model = c.model;
  }
  if (c.effort !== undefined) {
    if (s.provider === 'gemini' && c.effort !== 'default') throw new Error('gemini has no thinking setting that can be set from here');
    if (c.effort !== 'default' && !(EFFORTS as readonly string[]).includes(c.effort)) throw new Error(`thinking is one of ${EFFORTS.join(', ')}, or default`);
    s.effort = c.effort === 'default' ? undefined : c.effort;
  }
  if (c.mode !== undefined) {
    if (!(SESSION_MODES as readonly string[]).includes(c.mode)) throw new Error(`mode is one of ${SESSION_MODES.join(', ')}`);
    s.mode = c.mode as SessionMode;
  }
  if (c.allow !== undefined) {
    if (!ALLOWABLE.test(c.allow)) throw new Error(`"${c.allow}" is not a tool's name`);
    s.allowed = [...new Set([...(s.allowed ?? []), c.allow])];
  }
  return s;
}
