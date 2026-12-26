/**
 * A note nobody answers moves up on a deadline. Each severity has a time to answer; a note still
 * open past it closes for the role that missed it and goes to the next role that is on up the chart, and past the top
 * to a person. The move is recorded on the finding with the note's age and why the role did not answer, and the role's
 * next prompt says which of its notes moved.
 */
import type { Pack, RoleSettings } from './pack.ts';
import { SEVERITIES, type Item, type RoleStore, type Severity } from './store.ts';

const HOUR = 3_600_000;
/** The time a role has to answer a note, by severity. Info has as long as low, so no note is left open for ever. */
export const ANSWER_WITHIN: Readonly<Record<Severity, number>> = { critical: 4 * HOUR, high: 24 * HOUR, medium: 72 * HOUR, low: 168 * HOUR, info: 168 * HOUR };
const DURATION = /^([1-9]\d{0,4})(m|h|d)$/;
const UNIT = { m: 60_000, h: HOUR, d: 24 * HOUR } as const;
export const ESCALATED = 'escalated: ';

/** The deadlines in force: the defaults, with each severity that `escalation` in `.onecrew/roles.json` names replaced. A wrong entry refuses the whole setting. */
export function deadlines(settings: Pick<RoleSettings, 'escalation'>): Record<Severity, number> {
  const own = settings.escalation;
  if (own === undefined) return { ...ANSWER_WITHIN };
  const problems: string[] = [];
  const out: Record<Severity, number> = { ...ANSWER_WITHIN };
  if (!own || typeof own !== 'object' || Array.isArray(own)) problems.push("'escalation' must name severities with a duration each, such as { \"high\": \"12h\" }");
  else for (const [sev, v] of Object.entries(own)) {
    if (!(SEVERITIES as readonly string[]).includes(sev)) { problems.push(`'escalation.${sev}' is not a severity (${SEVERITIES.join(', ')})`); continue; }
    const m = typeof v === 'string' ? DURATION.exec(v) : null;
    if (!m) { problems.push(`'escalation.${sev}' must be a duration such as 30m, 4h or 2d, not ${JSON.stringify(v)}`); continue; }
    out[sev as Severity] = Number(m[1]) * UNIT[m[2] as keyof typeof UNIT];
  }
  if (problems.length) throw new Error(`refused: .onecrew/roles.json has wrong escalation entries, so no note is moved on them:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  return out;
}

/** An age in the largest whole unit: 90 minutes is 1h, 30 hours is 1d. */
export const age = (ms: number): string => ms >= 24 * HOUR ? `${Math.floor(ms / (24 * HOUR))}d` : ms >= HOUR ? `${Math.floor(ms / HOUR)}h` : `${Math.max(1, Math.floor(ms / 60_000))}m`;

/** Why a role left a note unanswered, from its run log since the note arrived. */
export function whyUnanswered(store: RoleStore, role: string, since: number): string {
  const runs = store.runs().filter((r) => r.role === role && r.at >= since);
  const last = runs.at(-1);
  if (!last) return `${role} has not run since the note arrived`;
  if (last.outcome === 'refused') return `${role}'s last run was refused: ${last.reason ?? 'no reason given'}`;
  if (last.outcome === 'failed') return `${role}'s last run failed${last.reason ? `: ${last.reason}` : ''}`;
  return `${role} ran but did not answer it`;
}

export interface Moved { note: string; from: string; to: string | null; age: string; why: string; title: string; severity: Severity; /** The note or person item it moved to, when a new one was opened. */ item?: string }

/** The next role that is on above `role` on the chart, or null when the chain ends and a person answers. */
function nextUp(role: string, chart: Readonly<Record<string, readonly string[]>>, on: ReadonlySet<string>): string | null {
  const seen = new Set([role]);
  let at = chart[role]?.[0];
  while (at && !seen.has(at)) {
    if (on.has(at)) return at;
    seen.add(at);
    at = chart[at]?.[0];
  }
  return null;
}

/** Moves every role note that is past its deadline one level up. Returns what moved; running it again moves nothing more until a new deadline passes. */
export function escalateOverdue(store: RoleStore, packs: readonly Pick<Pack, 'name' | 'reportsTo'>[], enabled: readonly string[], limits: Readonly<Record<Severity, number>>, now: number): Moved[] {
  return store.alone(() => {
    const s = store.load();
    const chart = Object.fromEntries(packs.map((p) => [p.name, p.reportsTo]));
    const on = new Set(enabled);
    const moved: Moved[] = [];
    const open = (i: Item): boolean => i.status === 'open' || i.status === 'failed';
    for (const it of [...s.items]) {
      if (!it.to || it.status !== 'open' || now - it.createdAt < limits[it.severity]) continue;
      const from = it.to;
      const to = nextUp(from, chart, on);
      const took = age(now - it.createdAt);
      const why = whyUnanswered(store, from, it.createdAt);
      Object.assign(it, { status: 'read', reason: `${ESCALATED}no answer from ${from} in ${took}; ${why}`, updatedAt: now });
      const f = s.findings.find((x) => x.id === it.findingId);
      const there = s.items.some((i) => i.findingId !== undefined && i.findingId === it.findingId && i.id !== it.id && open(i) && (to === null ? !i.to : i.to === to));
      let item: string | undefined;
      if (!there) {
        item = `I-${String(s.next.I++).padStart(4, '0')}`;
        s.items.push({ id: item, kind: it.kind, role: it.role, title: it.title, severity: it.severity, ...(it.findingId ? { findingId: it.findingId } : {}), text: [`Moved up: ${from} did not answer in ${took} (${why}).`, ...(it.text ?? [])], status: 'open', createdAt: now, updatedAt: now, ...(to ? { to } : {}) });
      }
      if (f) {
        if (to === null) f.level = 'person';
        f.history.push({ at: now, change: `escalated from ${from} to ${to ?? 'a person'} after ${took} without an answer: ${why}` });
      }
      moved.push({ note: it.id, from, to, age: took, why, title: it.title, severity: it.severity, ...(item ? { item } : {}) });
    }
    if (moved.length) store.save(s);
    return moved;
  });
}

/** The notes to `role` that moved up because it did not answer them, since its last successful run. */
export function movedFrom(store: RoleStore, role: string): Item[] {
  const lastOk = store.runs().filter((r) => r.role === role && r.outcome === 'ok').at(-1)?.at ?? 0;
  return store.items().filter((i) => i.to === role && i.reason?.startsWith(ESCALATED) && i.updatedAt >= lastOk);
}
