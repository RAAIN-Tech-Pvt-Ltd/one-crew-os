/**
 * Where findings go, measured (ADR 0014, issue 277). A scenario switches roles on, plants findings as each role would
 * record them, and says which roles should get each one and whether a person should. Running it through the real
 * `recordRun` with the chart and watches gives routing precision and recall, the share of findings that reach a person,
 * the words a person reads per item, and how far a matter climbs before it reaches the top. A change to the chart, the
 * watches or the significance rule shows up in these numbers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathUp, routeVia, watchersOf } from './notes.ts';
import type { Pack } from './pack.ts';
import { recordRun, RoleStore, type RawFinding } from './store.ts';

export interface Planted { from: string; finding: RawFinding; expect: { to: string[]; person: boolean } }
export interface Scenario { name: string; enabled: string[]; planted: Planted[] }
export interface RoutingScore {
  findings: number;
  precision: number;
  recall: number;
  /** Of the findings, the share that became a person's item. The number the owner feels. */
  personShare: number;
  /** Whether each finding reached a person exactly when it should have: the share that did. */
  personAccuracy: number;
  wordsPerPersonItem: number;
  /** The roles a matter passes up from its sender to the top of the chart, on average, counting only roles that are on. */
  pathLength: number;
}

const ratio = (a: number, b: number): number => (b ? Math.round((a / b) * 1000) / 1000 : 1);
const words = (t: string): number => t.split(/\s+/).filter(Boolean).length;

export function runScenario(sc: Scenario, packs: readonly Pack[]): RoutingScore {
  const dir = mkdtempSync(join(tmpdir(), 'crew-routing-'));
  try {
    const st = new RoleStore(dir);
    const byName = new Map(packs.map((p) => [p.name, p]));
    const route = routeVia(packs, sc.enabled);
    const watchers = watchersOf(packs, sc.enabled);
    const roles = packs.map((p) => p.name);
    let tp = 0, predicted = 0, expected = 0, toPerson = 0, rightPerson = 0, personWords = 0, personItems = 0, path = 0;
    sc.planted.forEach((pl, n) => {
      const pack = byName.get(pl.from);
      if (!pack) throw new Error(`${sc.name}: no role '${pl.from}'`);
      const before = new Set(st.items().map((i) => i.id));
      const { log } = recordRun(st, pack, { findings: [pl.finding] }, { roles, route, watchers, now: n + 1 });
      if (log.outcome !== 'ok') throw new Error(`${sc.name}: ${pl.from}'s finding '${pl.finding.title}' was refused: ${log.reason}`);
      const fresh = st.items().filter((i) => !before.has(i.id));
      const got = new Set(fresh.filter((i) => i.to).map((i) => i.to!));
      const want = new Set(pl.expect.to);
      tp += [...got].filter((r) => want.has(r)).length;
      predicted += got.size;
      expected += want.size;
      const person = fresh.filter((i) => !i.to);
      if (person.length) toPerson++;
      if ((person.length > 0) === pl.expect.person) rightPerson++;
      for (const i of person) { personItems++; personWords += words([i.title, ...(i.text ?? []), pl.finding.detail ?? ''].join(' ')); }
      const chart = Object.fromEntries(packs.map((p) => [p.name, p.reportsTo]));
      path += pathUp(pl.from, chart).filter((r) => r !== pl.from && sc.enabled.includes(r)).length;
    });
    const total = sc.planted.length;
    return {
      findings: total, precision: ratio(tp, predicted), recall: ratio(tp, expected), personShare: ratio(toPerson, total),
      personAccuracy: ratio(rightPerson, total), wordsPerPersonItem: personItems ? Math.round(personWords / personItems) : 0, pathLength: ratio(path, total),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The headline limits from issue 277: routing at least 0.9 both ways, and at most 0.3 of findings reaching a person. */
export const TARGET = { precision: 0.9, recall: 0.9, personShare: 0.3 } as const;

/** Each way a scenario is worse than its baseline or misses the target, in words. */
export function routingRegressions(now: Record<string, RoutingScore>, baseline: Record<string, RoutingScore>): string[] {
  const out: string[] = [];
  for (const [name, was] of Object.entries(baseline)) {
    const is = now[name];
    if (!is) { out.push(`${name}: did not run`); continue; }
    if (is.precision < was.precision) out.push(`${name}: routing precision ${is.precision} is below ${was.precision}`);
    if (is.recall < was.recall) out.push(`${name}: routing recall ${is.recall} is below ${was.recall}`);
    if (is.personAccuracy < was.personAccuracy) out.push(`${name}: person accuracy ${is.personAccuracy} is below ${was.personAccuracy}`);
    if (is.personShare > was.personShare) out.push(`${name}: ${is.personShare} of findings reach a person, more than ${was.personShare}`);
    if (is.wordsPerPersonItem > was.wordsPerPersonItem) out.push(`${name}: a person reads ${is.wordsPerPersonItem} words an item, more than ${was.wordsPerPersonItem}`);
  }
  for (const [name, is] of Object.entries(now)) {
    if (is.precision < TARGET.precision) out.push(`${name}: routing precision ${is.precision} is under the target ${TARGET.precision}`);
    if (is.recall < TARGET.recall) out.push(`${name}: routing recall ${is.recall} is under the target ${TARGET.recall}`);
    if (is.personShare > TARGET.personShare) out.push(`${name}: ${is.personShare} of findings reach a person, over the target ${TARGET.personShare}`);
  }
  return out;
}
