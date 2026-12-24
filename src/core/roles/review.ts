/**
 * The weekly company review (issue 235): once every weekly role has run this week, the open findings of all roles
 * become at most five decisions, ranked by severity and then age, each grouped under the objective it serves and
 * linked to its findings. The same problem raised by two roles is one decision.
 *
 * With a chart (ADR 0014) it is a roll-up for one top of the chart: it covers the findings that reached a person and
 * whose roles report up to that top, and the notes sent to the top itself. A matter a team settled between its roles
 * never reaches it. Each decision names the roles it came up through.
 */
import { parseCadence } from '../schedule/schedule.ts';
import type { Pack, RoleSettings } from './pack.ts';
import { pathUp } from './notes.ts';
import { rank, type Finding, type RoleStore, type Severity } from './store.ts';

export interface Decision { title: string; severity: Severity; roles: string[]; findings: string[]; objective?: string; firstSeen: number; /** The roles between the raising roles and the top. */ through: string[] }
export interface Review { waiting: string[]; decisions: Decision[]; lines: string[]; /** Matters past `max`, counted, not listed. */ left?: number }

const OPEN: Finding['status'][] = ['new', 'updated', 'accepted'];
const words = (t: string): string[] => [...new Set(t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];

/** Monday 00:00 local time of the week that holds `now`. */
export function weekStart(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** The switched-on roles that run weekly, other than the reviewer. */
export function weeklyRoles(packs: readonly Pick<Pack, 'name' | 'cadence'>[], settings: Pick<RoleSettings, 'enabled'>, reviewer: string): string[] {
  return packs.filter((p) => p.name !== reviewer && settings.enabled.includes(p.name) && p.cadence && parseCadence(p.cadence).kind === 'weekly').map((p) => p.name).sort();
}

export interface ReviewOptions {
  roles: readonly string[];
  objectives: readonly string[];
  now: number;
  max?: number;
  /** Who reports to whom; with `top`, the review covers only what came up to that top. */
  chart?: Readonly<Record<string, readonly string[]>>;
  top?: string;
  /** For the company-wide top: the other tops. It also takes what reaches a person from a chart with no top of its own. */
  otherTops?: readonly string[];
  /** The report's name and when it is for, such as "Daily report" and "today". */
  name?: string;
  when?: string;
  /** Whether a closing line counts the matters past `max`. The CEO's review turns it on; the daily report counts the whole Inbox itself. */
  countLeft?: boolean;
}

/** Whether a finding is the top's to decide: it reached a person through the top's chart, or was sent to the top. */
function reached(f: Finding, top: string, chart: Readonly<Record<string, readonly string[]>>, otherTops?: readonly string[]): boolean {
  if (f.level === 'roles') return (f.to ?? []).includes(top);
  const end = pathUp(f.role, chart).at(-1)!;
  return end === top || (!!otherTops && !otherTops.includes(end));
}

export function weeklyReview(store: RoleStore, o: ReviewOptions): Review {
  const from = weekStart(o.now);
  const ran = new Set(store.runs().filter((r) => r.at >= from).map((r) => r.role));
  const waiting = o.roles.filter((r) => !ran.has(r));
  if (waiting.length) return { waiting, decisions: [], lines: [`The weekly review waits for ${waiting.join(', ')} to run this week.`] };

  const groups = new Map<string, Decision>();
  const chart = o.chart ?? {};
  const name = o.name ?? 'Weekly review';
  const ours = (f: Finding): boolean => (o.top ? reached(f, o.top, chart, o.otherTops) : f.level !== 'roles');
  const between = (role: string): string[] => (o.top ? pathUp(role, chart).slice(1, -1) : []);
  for (const f of store.findings().filter((x) => OPEN.includes(x.status) && ours(x))) {
    const key = `${f.subject.trim().toLowerCase()}\n${f.kind.trim().toLowerCase()}`;
    const d = groups.get(key);
    if (!d) { groups.set(key, { title: f.title, severity: f.severity, roles: [f.role], findings: [f.id], firstSeen: f.firstSeen, through: between(f.role) }); continue; }
    if (!d.roles.includes(f.role)) { d.roles.push(f.role); for (const r of between(f.role)) if (!d.through.includes(r)) d.through.push(r); }
    d.findings.push(f.id);
    if (rank(f.severity) > rank(d.severity)) { d.severity = f.severity; d.title = f.title; }
    d.firstSeen = Math.min(d.firstSeen, f.firstSeen);
  }
  const ranked = [...groups.values()].sort((a, b) => rank(b.severity) - rank(a.severity) || a.firstSeen - b.firstSeen || a.title.localeCompare(b.title));
  const left = Math.max(0, ranked.length - (o.max ?? 5));
  const decisions = ranked
    .slice(0, o.max ?? 5)
    .map((d) => {
      const text = d.title.toLowerCase();
      const objective = o.objectives.find((ob) => words(ob).some((w) => text.includes(w)));
      return objective ? { ...d, objective } : d;
    });
  const when = o.when ?? 'this week';
  const lines = decisions.length
    ? [`${name}: ${decisions.length} decision${decisions.length === 1 ? '' : 's'} for you ${when}.`,
      ...decisions.map((d, i) => `${i + 1}. ${d.title} (${d.severity}; raised by ${d.roles.join(' and ')}${d.through.length ? `; came up through ${d.through.join(' and ')}` : ''}; ${d.objective ? `serves "${d.objective}"` : 'serves no stated objective'}). Findings: ${d.findings.join(', ')}.`)]
    : [`${name}: no role has an open finding for you ${when}.`];
  if (left && o.countLeft) lines.push(`${left} more matter${left === 1 ? '' : 's'} not listed here: onecrew inbox lists them.`);
  return { waiting: [], decisions, lines, left };
}
