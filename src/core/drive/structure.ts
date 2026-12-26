/**
 * Putting the company Drive in order. `planDrive` compares the Drive with the layout and says, step by step, what would be
 * made, renamed, moved, shared and no longer shared; it changes nothing. `applyDrive` does what an owner approved, and
 * nothing when the Drive changed since they looked. No step deletes anything, and names and places can be put back.
 */
import { createHash } from 'node:crypto';
import { FOLDER, type DriveApi, type DriveFile, type DrivePermission } from './api.ts';
import { passes, type Person } from './access.ts';
import { depthOf, parentKey, TOP, type DriveConfig, type Expanded } from './layout.ts';

export type DriveStep =
  | { do: 'make'; key: string; name: string; in: string; words: string }
  | { do: 'use'; key: string; id: string; words: string }
  | { do: 'rename'; key: string; id: string; name: string; was: string; words: string }
  | { do: 'move'; key?: string; id: string; name: string; to: string; from: string; words: string }
  | { do: 'share'; key: string; with: Omit<DrivePermission, 'id'>; words: string }
  | { do: 'end'; key: string; id: string; permission: string; words: string };
export interface DrivePlan { steps: DriveStep[]; /** Whom the company folder itself is shared with. In Google Drive that reaches every folder inside it, Restricted too. */ wide: string[]; /** Folders beside the structure, for the owner to place or leave. */ others: { id: string; name: string; suggest?: string; place?: string }[]; notes: string[]; places: { key: string; name: string }[]; hash: string }

/** Mail addresses anyone can have: sharing with such a domain would share with the world. */
const PUBLIC = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail|aol|gmx|zoho|mail)\./i;
/** The one mail domain everyone active here has, when it is the company's own. */
export function ownDomain(people: readonly Person[]): string | undefined {
  const all = new Set(people.filter((p) => p.status === 'active').map((p) => p.email.split('@')[1]?.toLowerCase() ?? ''));
  const [d] = all;
  return all.size === 1 && d && !PUBLIC.test(d) ? d : undefined;
}

/** Whom the Drive should share a folder with, from the layout's rule and the people as they are now. */
export function wanted(e: Expanded, people: readonly Person[]): Omit<DrivePermission, 'id'>[] {
  if (e.closed) return [];
  const active = people.filter((p) => p.status === 'active'), owner = e.template.includes('{employee}') ? e.key.split('/').pop() : undefined, domain = ownDomain(people);
  const out: Omit<DrivePermission, 'id'>[] = [];
  if (domain && e.read.everyone) out.push({ type: 'domain', role: e.write.everyone ? 'writer' : 'reader', domain });
  for (const p of active) {
    const write = passes(e.write, p, owner), read = write || passes(e.read, p, owner);
    if (!read || (domain && e.read.everyone && (!write || e.write.everyone))) continue;
    out.push({ type: 'user', role: write ? 'writer' : 'reader', emailAddress: p.email.toLowerCase() });
  }
  return out;
}

const SAME: [RegExp, string][] = [[/^(hr|human resources|people|staff|personnel)\b/i, 'hr'], [/^(finance|accounts?|accounting|tax|billing)\b/i, 'finance'], [/^(payroll|salar)/i, 'finance/payroll'], [/^(legal|certificates?|contracts?|registration)\b/i, 'company/legal'], [/^(polic|handbook)/i, 'company/policies'], [/^(knowledge|wiki|docs?|documentation|guides?|templates?|brand)\b/i, 'company/knowledge'], [/^(projects?|clients?|products?)\b/i, 'projects/active'], [/^(archive|old)\b/i, 'projects/archive']];
const suggestion = (name: string, layout: readonly Expanded[]): string | undefined => SAME.find(([re]) => re.test(name))?.[1] ?? layout.find((e) => e.template === 'departments/{department}' && e.name.toLowerCase() === name.toLowerCase())?.key;
const ROLE = { writer: 'edit', reader: 'open' } as Record<string, string>;
const who = (p: Omit<DrivePermission, 'id'>): string => (p.type === 'anyone' ? 'anyone with the link' : p.type === 'domain' ? `everyone at ${p.domain}` : p.emailAddress ?? 'someone');
const same = (a: Omit<DrivePermission, 'id'>, b: Omit<DrivePermission, 'id'>): boolean => a.type === b.type && (a.emailAddress ?? a.domain ?? '').toLowerCase() === (b.emailAddress ?? b.domain ?? '').toLowerCase();

export interface PlanInput { api: DriveApi; layout: Expanded[]; config: DriveConfig; people: readonly Person[]; /** The account the Drive is connected as; its own access is never touched. */ account?: string; /** Where the owner put the folders beside the structure: a folder's id to a layout key. */ places?: Record<string, string>; /** End the sharing of the company folder itself, which reaches everything inside it. */ closeTop?: boolean }

export async function planDrive(i: PlanInput): Promise<DrivePlan> {
  const { api, layout, config } = i, top = config.root, given = top ? await api.file(top) : undefined;
  if (!top || !given) throw new Error('connect Google Drive and choose the company folder first, on the Connections page');
  const label = (key: string): string => layout.find((e) => e.key === key)?.name ?? key, steps: DriveStep[] = [], notes: string[] = [], at = new Map<string, DriveFile>(), used = new Set<string>([top]);
  const childrenOf = new Map<string, Promise<DriveFile[]>>(), children = (id: string): Promise<DriveFile[]> => { const had = childrenOf.get(id); if (had) return had; const c = api.children(id).then((all) => all.filter((f) => f.mimeType === FOLDER)); childrenOf.set(id, c); return c; };
  if (given.name === TOP) at.set('onecrew', given);
  // A folder two entries were given goes to the closed one, so nothing private lands in a shared place.
  const strict = (e: Expanded): number => ({ restricted: 0, personal: 0, department: 1, internal: 2, open: 3 })[e.sensitivity];
  const known = new Map(await Promise.all([...new Set(Object.values(config.folders))].map(async (id) => [id, await api.file(id)] as const)));
  for (const e of [...layout].sort((a, b) => strict(a) - strict(b))) {
    const id = config.folders[e.key];
    if (!id || at.has(e.key)) continue;
    if (used.has(id)) { if (id !== top) notes.push(`${e.name} and another folder are the same one in the Drive, so ${e.name} gets a folder of its own`); continue; }
    const f = known.get(id);
    if (f && f.mimeType === FOLDER) { at.set(e.key, f); used.add(id); } else notes.push(`${e.name} was set up before and is gone from the Drive, so it is made again`);
  }
  const ordered = [...layout].sort((a, b) => depthOf(layout, a) - depthOf(layout, b));
  for (const e of ordered) {
    const up = parentKey(e), home: string | undefined = up === undefined ? top : at.get(up)?.id;
    let f = at.get(e.key);
    if (!f && home) {
      f = (await children(home)).find((c) => c.name.toLowerCase() === e.name.toLowerCase() && !used.has(c.id));
      if (f) { at.set(e.key, f); used.add(f.id); steps.push({ do: 'use', key: e.key, id: f.id, words: `Use the folder ${f.name} that is there already` }); }
    }
    if (!f) { steps.push({ do: 'make', key: e.key, name: e.name, in: up ?? '', words: `Make ${e.name}${up ? ` in ${label(up)}` : ''}: ${e.purpose}` }); continue; }
    if (f.id === top) continue;
    if (f.name !== e.name) steps.push({ do: 'rename', key: e.key, id: f.id, name: e.name, was: f.name, words: `Rename ${f.name} to ${e.name}` });
    if (!home || f.parents[0] !== home) steps.push({ do: 'move', key: e.key, id: f.id, name: e.name, to: up ?? '', from: f.parents[0] ?? '', words: `Move ${f.name}, with everything in it, into ${up ? label(up) : 'the company folder'}` });
  }
  const others: DrivePlan['others'] = [], beside = [...await children(top), ...(at.get('onecrew') && at.get('onecrew')!.id !== top ? await children(at.get('onecrew')!.id) : [])].filter((f) => !used.has(f.id));
  for (const f of beside) {
    const suggest = suggestion(f.name, layout), place = i.places?.[f.id];
    others.push({ id: f.id, name: f.name, ...(suggest ? { suggest } : {}), ...(place ? { place } : {}) });
    if (!place) continue;
    if (!layout.some((e) => e.key === place && !e.closed)) throw new Error(`${place} is not a folder of the structure that takes files`);
    steps.push({ do: 'move', id: f.id, name: f.name, to: place, from: f.parents[0] ?? '', words: `Move ${f.name}, with everything in it, into ${label(place)}` });
  }
  const mine = (p: Omit<DrivePermission, 'id'>): boolean => i.account !== undefined && p.emailAddress?.toLowerCase() === i.account.toLowerCase();
  const sharing = new Map(await Promise.all(ordered.flatMap((e) => { const f = at.get(e.key); return f ? [f] : []; }).map(async (f) => [f.id, await api.permissions(f.id)] as const)));
  for (const e of ordered) {
    const want = wanted(e, i.people).filter((p) => !mine(p)), f = at.get(e.key), have = f ? sharing.get(f.id)!.filter((p) => !mine(p) && !['owner', 'organizer', 'fileOrganizer'].includes(p.role)) : [];
    for (const p of have) {
      const w = want.find((x) => same(x, p));
      if (w && (w.role === p.role || (w.role === 'reader' && p.role === 'commenter'))) continue;
      if (!w && p.type === 'group') { notes.push(`${e.name} is also shared with the Google group ${p.emailAddress ?? ''}. OneCrew does not know who is in it, so it is left alone`); continue; }
      steps.push({ do: 'end', key: e.key, id: f!.id, permission: p.id!, words: w ? `${who(p)}: from ${ROLE[p.role] ?? p.role} to ${ROLE[w.role]} on ${e.name}` : `Stop sharing ${e.name} with ${who(p)}` });
      if (w) steps.push({ do: 'share', key: e.key, with: w, words: `Let ${who(w)} ${ROLE[w.role]} ${e.name}` });
    }
    for (const w of want) if (!have.some((p) => same(p, w))) steps.push({ do: 'share', key: e.key, with: w, words: `Let ${who(w)} ${ROLE[w.role]} ${e.name}` });
  }
  const wide = (await api.permissions(top)).filter((p) => !mine(p) && !['owner', 'organizer', 'fileOrganizer'].includes(p.role));
  // First, so that nothing made or moved below takes it over.
  if (i.closeTop) for (const p of wide) steps.unshift({ do: 'end', key: '', id: top, permission: p.id!, words: `Stop sharing the company folder itself with ${who(p)}` });
  if (!ownDomain(i.people)) notes.push('Your people have no mail domain of the company in common, so each is given access by their own address');
  return { steps, others, wide: wide.map(who), notes: [...new Set(notes)], places: ordered.filter((e) => !e.closed && !e.template.includes('{employee}')).map((e) => ({ key: e.key, name: pathName(layout, e) })), hash: createHash('sha256').update(JSON.stringify(steps)).digest('hex') };
}
export const pathName = (layout: readonly Expanded[], e: Expanded): string => { const up = layout.find((x) => x.key === parentKey(e)); return up ? `${pathName(layout, up)} / ${e.name}` : e.name; };

/** What to put back: folders renamed or moved, newest first. */
export interface Undo { id: string; name?: string; folder?: string }
export interface Applied { config: DriveConfig; done: number; failed: string[]; undo: Undo[] }

/** Does the approved steps in their order. One that fails is named and the rest goes on, but nothing is shared on a folder that did not reach its place. */
export async function applyDrive(i: PlanInput, hash: string, saved: (c: DriveConfig) => void = () => undefined): Promise<Applied> {
  const plan = await planDrive(i);
  if (plan.hash !== hash) throw new Error('the Drive or your people changed since you looked. Look at the plan again');
  const folders: Record<string, string> = Object.fromEntries(Object.entries(i.config.folders).filter(([, id]) => id !== i.config.root)), undo: Undo[] = [], failed: string[] = [], lost = new Set<string>();
  if ((await i.api.file(i.config.root!))?.name === TOP) folders.onecrew = i.config.root!;
  // Two entries with one folder: only the one the plan kept goes on with it.
  const seen = new Map<string, string>();
  for (const s of plan.steps) if (s.do === 'make') delete folders[s.key];
  for (const [k, id] of Object.entries(folders)) { if (seen.has(id)) delete folders[k]; else seen.set(id, k); }
  let done = 0;
  const config = (): DriveConfig => ({ ...i.config, folders: { ...folders } });
  const placeOf = (key: string): string => { const id = key === '' ? i.config.root : folders[key]; if (!id || lost.has(key)) throw new Error('the folder it belongs in is not there'); return id; };
  for (const s of plan.steps) {
    try {
      if (s.do === 'make') { folders[s.key] = (await i.api.create(placeOf(s.in), s.name, FOLDER)).id; saved(config()); }
      else if (s.do === 'use') { folders[s.key] = s.id; saved(config()); }
      else if (s.do === 'rename') { await i.api.place(s.id, { name: s.name }); undo.unshift({ id: s.id, name: s.was }); }
      else if (s.do === 'move') { await i.api.place(s.id, { folder: placeOf(s.to) }); if (s.from) undo.unshift({ id: s.id, folder: s.from }); }
      else if (s.do === 'end') await i.api.unshare(s.id, s.permission);
      else { if (lost.has(s.key)) throw new Error('the folder is not in its place'); await i.api.grant(folders[s.key]!, s.with); }
      done++;
    } catch (e) { if ('key' in s && s.key && (s.do === 'make' || s.do === 'move')) lost.add(s.key); failed.push(`${s.words}: ${(e as Error).message.slice(0, 160)}`); }
  }
  // A new folder takes the sharing of the folder it was made in; it is brought to what the layout says now.
  const made = new Set(plan.steps.flatMap((s) => (s.do === 'make' && folders[s.key] && !lost.has(s.key) ? [s.key] : [])));
  if (made.size) for (const s of (await planDrive({ ...i, config: config(), places: {}, closeTop: false })).steps) {
    if (!('key' in s) || !s.key || !made.has(s.key)) continue;
    try {
      if (s.do === 'end') await i.api.unshare(s.id, s.permission);
      else if (s.do === 'share') await i.api.grant(folders[s.key]!, s.with);
    } catch (e) { failed.push(`${s.words}: ${(e as Error).message.slice(0, 160)}`); }
  }
  saved(config());
  return { config: config(), done, failed: [...new Set(failed)], undo };
}

/** Names and places as they were. Sharing stays as it is now, so putting a folder back opens it to nobody new. */
export async function undoDrive(api: DriveApi, undo: readonly Undo[]): Promise<{ done: number; failed: string[] }> {
  const failed: string[] = [];
  let done = 0;
  for (const u of undo) try { await api.place(u.id, { ...(u.name ? { name: u.name } : {}), ...(u.folder ? { folder: u.folder } : {}) }); done++; } catch (e) { failed.push((e as Error).message.slice(0, 160)); }
  return { done, failed };
}
