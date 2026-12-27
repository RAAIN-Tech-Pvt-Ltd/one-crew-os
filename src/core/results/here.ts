/** Results on a person's own computer: what a job or an assistant that ran here left goes where they chose. */
import { hasRegistry } from '../company/people.ts';
import { signedInEmployee } from '../company/github-org.ts';
import { placesFor, placesOf, preferences, savePreferences, setPlaces, type Places } from '../company/preferences.ts';
import { dataHome } from '../paths.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { addNote, RoleStore, type Item } from '../roles/store.ts';
import type { RunRecord } from '../schedule/check-run.ts';
import { companyHands, handOver, parsePlaces, placeWords, type Desk, type Result } from './places.ts';

const ENDED: Record<RunRecord['outcome'], string> = { passed: 'found nothing to do', found: 'finished', failed: 'failed', timeout: 'took too long', waiting: 'is waiting' };
export const jobResult = (r: Pick<RunRecord, 'job' | 'outcome' | 'startedAt' | 'summary' | 'tail'>): Result => ({
  of: `job:${r.job}`, title: `${r.job} ${ENDED[r.outcome]}`, lines: (r.summary?.length ? r.summary : r.tail).filter((l) => l.trim()).slice(0, 400), at: r.startedAt, found: r.outcome !== 'passed',
});
/** What one run of an assistant left for a person: its report, its questions and its findings, as one result. */
export function roleResult(role: string, title: string, items: readonly Item[], since: number): Result | undefined {
  const mine = items.filter((i) => i.role === role && !i.to && i.updatedAt > since && i.status === 'open' && !i.message && !i.post);
  if (!mine.length) return undefined;
  return { of: `role:${role}`, title: mine.length === 1 ? `${title}: ${mine[0]!.title}` : title, lines: mine.flatMap((i) => [...(mine.length > 1 || i.findingId ? [`${i.title} (${i.id}, ${i.severity})`] : []), ...(i.text ?? [])]), at: Math.max(...mine.map((i) => i.updatedAt)), found: true };
}

type Here = { home?: string; api?: GitHubApi; desk?: Partial<Desk> };
/** Only what the person chose for this one: with nothing set, a job is told as its own `notify` says and an assistant in the Inbox. */
export async function deliverHere(root: string, r: Result, o: Here = {}): Promise<string[]> {
  const mine = preferences(o.home ?? dataHome(), undefined);
  return mine.results?.[r.of] ? handHere(root, r, placesFor(mine, r.of)!, o) : [];
}
/** Sends one report on, now, to places named as a command names them. */
export async function sendHere(root: string, r: Result, places: string, o: Here = {}): Promise<string[]> {
  const said = await handHere(root, r, { ...placesOf(parsePlaces(places)), inbox: false }, o);
  if (said.length && said.every((l) => l.startsWith('Not delivered'))) throw new Error(said.join('\n'));
  return said;
}
export async function handHere(root: string, r: Result, to: Places, o: Here): Promise<string[]> {
  const home = o.home ?? dataHome(), api = o.api ?? ghApi;
  let who: string | undefined;
  if ((to.folder || to.apps?.length) && hasRegistry(root)) try { who = signedInEmployee(root, api).employee.id; } catch { /* the place then says it does not know who it is for */ }
  return handOver(to, r, {
    ...companyHands({ root, home, who, ...o.desk }),
    issue: (repo, title, body) => { const x = api.call('POST', `repos/${repo}/issues`, { title: title.slice(0, 250), body }) as { number?: number; html_url?: string }; return `Issue #${x.number} in ${repo}: ${x.html_url ?? ''}`.trim(); },
    // An assistant's items are in the Inbox already; a job's result is added to it.
    inbox: (title, lines) => { if (r.of.startsWith('job:') || lines.some((l) => l.startsWith('Not delivered'))) addNote(new RoleStore(root, o.home), 'chief-of-staff', title, lines); },
  });
}

export const placesChosen = (home: string, of: string): boolean => preferences(home, undefined).results?.[of] !== undefined;
/** Shows or sets where the results of one job or assistant go on this computer; `none` goes back to how it came. */
export function resultsHere(home: string, of: string, places?: string): string {
  if (places === 'none') savePreferences(home, undefined, (p) => ({ ...p, results: Object.fromEntries(Object.entries(p.results ?? {}).filter(([k]) => k !== of)) }));
  else if (places) setPlaces(home, undefined, of, placesOf(parsePlaces(places)));
  const to = preferences(home, undefined).results?.[of], name = of.split(':')[1]!;
  return to ? `What ${name} finds goes to ${placeWords(to)}${to.always ? ', also when it found nothing' : ''}.` : `Nothing is chosen for ${name}: ${of.startsWith('role:') ? 'its findings are in the Inbox' : 'it leaves a notice as its notify setting says'}.`;
}
