// Access that is suggested, asked for and given for a time, on GitHub and in the Drive. The Access page puts these in its tabs.
import { useState } from 'react';
import { AtSign, ExternalLink, EyeOff, FolderTree, FolderGit2, HandHelping, KeyRound, Lightbulb, Lock, MailQuestion, RefreshCw } from 'lucide-react';
import { act, can, useApi, when, type Loaded } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { Notice, perform } from './app.tsx';
import { Box, Row, Rows } from './box.tsx';
import { FormAction, type FormField } from './forms.tsx';
import { Listed } from './list.tsx';
import { Tree, type Node } from './Tree.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';

export interface Advice { id: string; kind: 'close' | 'give' | 'tell'; where: string; person?: string; text: string; why: string; todo?: object }
export interface Asked { id: string; who: string; kind: 'repo' | 'drive'; on: string; name: string; level: string; until?: string; why: string; at: string; state: string; by?: string; said?: string }
interface RepoRow { repo: string; private: boolean; archived: boolean; teams: { team: string; level: string }[]; people: { login: string; level: string; person?: string; outside?: boolean }[]; open?: string }
export interface More {
  decides: boolean; advice: Advice[]; hidden: number; requests: Asked[]; timed: { repo: string; login: string; level: string; until: string }[];
  grants: { id: string; on: string; name: string; words: string; level: string; until?: string; by: string; at: string; over: boolean }[];
  github: { org: string; at: number; everyone?: string; repos: RepoRow[]; problems: string[] } | null; needs?: string; drive: boolean;
  folders: { value: string; label: string }[]; accounts: { id: string; address: string; waits: string }[];
  structure: { key: string; name: string; parent?: string; purpose: string; closed: boolean; opens: string; edits: string; url?: string }[];
}
export interface Mine { requests: Asked[]; org: string | null; folders: { value: string; label: string }[]; drive: boolean; address?: string; waits?: string; hidden: boolean }

export const REPO_LEVELS = [
  { value: 'read', label: 'Read: see the code, issues and pull requests' }, { value: 'write', label: 'Change: also push code and merge pull requests' },
  { value: 'maintain', label: 'Manage: also change most settings' }, { value: 'admin', label: 'Everything: also give access and delete the repository' },
];
const DRIVE_LEVELS = [{ value: 'view', label: 'View: open and download' }, { value: 'edit', label: 'Edit: also change and add files' }];
export const LEVEL: Record<string, string> = { none: 'No access', read: 'Read', triage: 'Read and sort issues', write: 'Change', maintain: 'Manage', admin: 'Everything', view: 'View', edit: 'Edit' };
export const untilField = (hint = 'Leave empty for no end. On the day after, it ends by itself'): FormField => ({ name: 'until', label: 'Last day', kind: 'date', hint });
/** The Drive's folders as a tree to choose from. */
const driveNodes = (m: Pick<More, 'structure'>): Node[] => m.structure.map((s) => ({ id: s.key, name: s.name, ...(s.parent ? { parent: s.parent } : {}) }));

/** What to end and what to give, chosen one by one and approved together. */
export function Suggestions({ m, only, reload, title = 'Suggested changes' }: { m: More; only?: (a: Advice) => boolean; reload: () => void; title?: string }) {
  const all = m.advice.filter((a) => !only || only(a)), [chosen, setChosen] = useState<string[]>([]), live = chosen.filter((id) => all.some((a) => a.id === id)), sure = m.decides && can('access-accept');
  const doable = all.filter((a) => a.todo);
  const line = (a: Advice) => <li key={a.id} className="flex items-start gap-3 px-3 py-2.5 text-sm">
    {a.todo && sure ? <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" aria-label={a.text} checked={live.includes(a.id)} onChange={(e) => setChosen(e.target.checked ? [...live, a.id] : live.filter((x) => x !== a.id))} /> : <span className="size-4 shrink-0" aria-hidden />}
    <div className="min-w-0 flex-1"><p className="break-words font-medium">{a.text}</p><p className="break-words text-xs text-muted-foreground">{a.why}.</p></div>
    <Badge variant={a.kind === 'close' ? 'warning' : a.kind === 'give' ? 'info' : 'secondary'}>{a.kind === 'close' ? 'Take away' : a.kind === 'give' ? 'Give' : 'To know'}</Badge>
    {sure ? <Button size="sm" variant="ghost" aria-label={`Do not suggest again: ${a.text}`} title="Do not suggest again" onClick={() => void perform(() => act('access-hide', { id: a.id }), reload)}><EyeOff /></Button> : null}
  </li>;
  return <Box icon={Lightbulb} title={`${title}${all.length ? ` (${all.length})` : ''}`} about="Worked out from each person's department, role, teams and work. Nothing changes until you approve it, and each is checked again then."
    action={sure && doable.length ? <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setChosen(live.length === Math.min(doable.length, 50) ? [] : doable.slice(0, 50).map((a) => a.id))}>{live.length === Math.min(doable.length, 50) ? 'Choose none' : doable.length > 50 ? 'Choose the first 50' : 'Choose all'}</Button>
      {live.length ? <FormAction key={live.join()} action="access-accept" confirm extra={{ ids: live }} label={`Approve ${live.length}`} size="sm" variant="default" icon={KeyRound} title={`Make ${live.length} change${live.length === 1 ? '' : 's'}?`} submit="Approve" onDone={() => { setChosen([]); reload(); }} description="They count on GitHub and in the Drive at once." steps={all.filter((a) => live.includes(a.id)).map((a) => a.text)} fields={[]} /> : null}</div> : null}>
    {all.length ? <Listed items={all} text={(a) => `${a.text} ${a.why} ${a.person ?? ''}`} label="suggestions" size={10} loose filter={{ label: 'Where', of: (a) => a.where }}>{(shown) => <ul className="divide-y rounded-lg border">{shown.map(line)}</ul>}</Listed> : <p className="text-sm text-muted-foreground">Nothing to change.</p>}
  </Box>;
}

/** Requests that wait for an owner. */
export function Requests({ m, reload }: { m: More; reload: () => void }) {
  if (!m.requests.length) return null;
  return <Box icon={MailQuestion} title={`Asked for (${m.requests.length})`} about="People who need something they cannot open yet.">
    <Rows>{m.requests.map((r) => <Row key={r.id} name={`${r.who} asks to ${r.level} ${r.name}${r.until ? ` until ${r.until}` : ''}`} note={`${when(r.at)}: ${r.why}`}>
      {m.decides && can('access-answer') ? <>
        <FormAction action="access-answer" confirm extra={{ id: r.id, yes: true }} label="Yes" size="sm" variant="default" title={`Give ${r.who} access?`} submit="Give access" onDone={reload} description={`${r.name}. They asked because: ${r.why}`} fields={[{ name: 'level', label: 'What they may do', kind: 'select', value: r.level, options: r.kind === 'repo' ? REPO_LEVELS.slice(0, 2) : DRIVE_LEVELS }, { ...untilField(), value: r.until ?? '' }]} />
        <FormAction action="access-answer" confirm extra={{ id: r.id, yes: false }} label="No" size="sm" title={`Say no to ${r.who}?`} submit="Say no" onDone={reload} fields={[{ name: 'said', label: 'Why', kind: 'area', hint: 'They read it' }]} />
      </> : null}</Row>)}</Rows>
  </Box>;
}

const STATE: Record<string, { text: string; tone: 'info' | 'success' | 'destructive' | 'secondary' }> = { open: { text: 'Waits for an answer', tone: 'info' }, given: { text: 'Given', tone: 'success' }, refused: { text: 'No', tone: 'destructive' }, withdrawn: { text: 'Taken back', tone: 'secondary' } };
/** What a person does about their own access: asks, and says which Google account is theirs. */
export function MyAccess() {
  const data = useApi<Mine>('access-mine'), m = data.data;
  if (!m || !can('access-ask')) return null;
  const kinds = [...(m.org ? [{ value: 'repo', label: 'A repository on GitHub' }] : []), ...(m.drive ? [{ value: 'drive', label: 'A folder in Google Drive' }, { value: 'file', label: 'One file in Google Drive' }] : [])];
  return <>
    {kinds.length || m.requests.length ? <Box icon={HandHelping} title="Need something else?" about="Ask a company owner. You get the answer here and in your Inbox."
      action={kinds.length ? <AskForm m={m} kinds={kinds} reload={data.reload} /> : null}>
      {m.requests.length ? <Rows>{m.requests.map((r) => <Row key={r.id} name={`${LEVEL[r.level] ?? r.level}: ${r.name}`} note={`${when(r.at)}${r.until ? `, until ${r.until}` : ''}${r.by ? `. Answered by ${r.by}` : ''}${r.said ? `: ${r.said}` : ''}`}>
        <Badge variant={STATE[r.state]?.tone ?? 'secondary'}>{STATE[r.state]?.text ?? r.state}</Badge>{r.state === 'open' ? <Button size="sm" variant="ghost" onClick={() => void perform(() => act('access-withdraw', { id: r.id }), data.reload)}>Take back</Button> : null}</Row>)}</Rows> : null}
    </Box> : null}
    {m.drive ? <Box icon={AtSign} title="Your Google account" about="Your folders in the company Drive are shared with this address. A personal one, such as Gmail, works too."
      action={<FormAction action="drive-address" confirm label={m.address || m.waits ? 'Change' : 'Add it'} size="sm" variant={m.address ? 'outline' : 'default'} title="Your Google account" submit="Save" onDone={data.reload} description="The address you sign in to Google with." fields={[{ name: 'email', label: 'Email address', kind: 'email', required: true, value: m.waits ?? m.address ?? '', placeholder: 'you@gmail.com' }]} />}>
      {m.waits ? <Notice tone="info">{m.waits} waits for a company owner's yes.</Notice> : m.address ? <p className="text-sm">{m.address}</p> : <Notice>{m.hidden ? 'GitHub keeps your address private, so ' : ''}{m.hidden ? 'none' : 'No address'} is known, and nothing in the Drive reaches you yet.</Notice>}
    </Box> : null}
  </>;
}
function AskForm({ m, kinds, reload }: { m: Mine; kinds: { value: string; label: string }[]; reload: () => void }) {
  return <FormAction action="access-ask" confirm label="Ask for access" size="sm" variant="default" icon={HandHelping} title="Ask for access" submit="Ask" onDone={reload} fields={[
    { name: 'kind', label: 'What you need', kind: 'select', options: kinds },
    { name: 'on', label: 'Which one', required: true, options: (v) => (v.kind === 'drive' ? m.folders : []), kindOf: (v) => (v.kind === 'drive' ? 'tree' : 'text'), hintOf: (v) => (v.kind === 'repo' ? `The repository's name in ${m.org}` : v.kind === 'file' ? 'In Google Drive: Share, Copy link, and paste it here' : undefined) },
    { name: 'level', label: 'What you need to do', kind: 'select', options: (v) => (v.kind === 'repo' ? REPO_LEVELS.slice(0, 2) : DRIVE_LEVELS) },
    { name: 'why', label: 'Why you need it', kind: 'area', required: true, placeholder: 'I take over the billing work from Dana this month' },
    untilField('For a short job, say when it ends. Leave empty if you need it from now on'),
  ]} />;
}

/** Every person's Google account, and adding one that is missing. */
export function Accounts({ m, reload }: { m: More; reload: () => void }) {
  if (!m.drive) return null;
  const list = [...m.accounts].sort((a, b) => Number(a.address !== '' && !a.waits) - Number(b.address !== '' && !b.waits) || a.id.localeCompare(b.id));
  return <Box icon={AtSign} title="Google accounts" about="The Drive shares each person's folders with this address. It may be a personal one: it does not have to be the company's.">
    <Listed items={list} text={(a) => `${a.id} ${a.address} ${a.waits}`} label="people" size={10} loose>{(shown) => <Rows>{shown.map((a) => <Row key={a.id} name={a.id} note={a.waits ? `They say it is ${a.waits}. Waits for an owner's yes under Suggested changes` : a.address || 'Not known, so nothing in the Drive reaches them'}>
      {a.address ? null : <Badge variant="warning">Missing</Badge>}
      {m.decides ? <FormAction action="drive-address" confirm extra={{ person: a.id }} label={a.address ? 'Change' : 'Add'} size="sm" variant={a.address ? 'ghost' : 'default'} title={`The Google account of ${a.id}`} submit="Save and share" onDone={reload} description="Everything they may open in the Drive is shared with this address at once, and no longer with the one before. Be sure it is theirs." fields={[{ name: 'email', label: 'Email address', kind: 'email', required: true, value: a.waits || a.address, placeholder: 'name@gmail.com' }]} /> : null}</Row>)}</Rows>}</Listed>
  </Box>;
}

/** The Drive as folders, with who opens each, and what was given beside it. */
export function DriveFolders({ m, to, reload }: { m: More; to: { value: string; label: string }[]; reload: () => void }) {
  const [at, setAt] = useState(''), one = m.structure.find((s) => s.key === at), open = m.structure.filter((s) => !s.closed), who = to.filter((t) => !t.value.startsWith('team:')).sort((a, b) => Number(b.value.startsWith('person:')) - Number(a.value.startsWith('person:')));
  const give = (extra: Record<string, unknown>, label: string, title: string, first: FormField[]) => m.decides && can('drive-give') ? <FormAction action="drive-give" confirm extra={extra} label={label} size="sm" icon={KeyRound} title={title} submit="Give access" onDone={reload} description="It is shared in Google Drive at once. What they may already open stays." fields={[...first, { name: 'to', label: 'Who', kind: 'select', options: who }, { name: 'level', label: 'What they may do', kind: 'select', options: DRIVE_LEVELS }, untilField()]} /> : null;
  return <Box icon={FolderTree} title="Folders and who opens them" about="Each person gets their folders from their department and role. Choose a folder to see who opens it, or to give someone more."
    action={give({ on: 'address' }, 'Share one file', 'Share one file or folder', [{ name: 'address', label: 'Its address in Google Drive', required: true, hint: 'In Google Drive: Share, Copy link', placeholder: 'https://docs.google.com/document/d/...' }])}>
    <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Tree nodes={driveNodes(m)} label="Google Drive folders" value={at} onSelect={setAt} className="max-h-[28rem] content-start overflow-y-auto rounded-lg border p-2" side={(n) => { const s = m.structure.find((x) => x.key === n.id); return s?.closed ? null : m.grants.some((g) => g.on === n.id) ? <Badge variant="info">Given to more</Badge> : null; }} />
      <div className="grid content-start gap-3 rounded-lg border p-4 text-sm">{one ? <>
        <div className="flex flex-wrap items-center gap-2"><h3 className="min-w-0 flex-1 break-words font-medium">{one.name}</h3>{one.url ? <Button size="sm" variant="ghost" asChild><a href={one.url} target="_blank" rel="noreferrer"><ExternalLink />Open in Drive</a></Button> : null}</div>
        <p className="text-muted-foreground">{one.purpose}.</p>
        {one.closed ? <p className="flex gap-2"><Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />It only holds other folders, and is shared with nobody itself. Choose one inside it.</p> : <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1"><dt className="text-muted-foreground">Open it</dt><dd>{one.opens}</dd><dt className="text-muted-foreground">Change it</dt><dd>{one.edits}</dd></dl>}
        {one.closed ? null : <div>{give({ on: one.key }, 'Give someone access', `Give access to ${one.name}`, [])}</div>}
      </> : <p className="text-muted-foreground">Choose a folder{open.length ? ` to see who opens it. ${open.length} hold files.` : '.'}</p>}</div>
    </div>
    {m.grants.length ? <section className="grid gap-2"><h3 className="text-sm font-medium">Given beside the structure</h3><Rows>{m.grants.map((g) => <Row key={g.id} name={`${g.words}: ${g.name}`} note={`By ${g.by} on ${g.at.slice(0, 10)}${g.until ? `. ${g.over ? 'Ended' : 'Until'} ${g.until}` : ''}`}><Badge variant={g.over ? 'warning' : 'secondary'}>{g.over ? 'Ended' : LEVEL[g.level]}</Badge>
      {m.decides && can('drive-end') ? <FormAction action="drive-end" confirm extra={{ id: g.id }} label="End" size="sm" variant="ghost" title={`End this access to ${g.name}?`} submit="End it" onDone={reload} description={`${g.words} keeps what their department and role give them.`} fields={[]} /> : null}</Row>)}</Rows></section> : null}
  </Box>;
}

const who = (r: RepoRow): string => [r.teams.length ? `${r.teams.length} team${r.teams.length === 1 ? '' : 's'}` : '', r.people.length ? `${r.people.length} by name` : ''].filter(Boolean).join(', ') || 'Organization owners only';
/** Every repository of the organization at a glance; one of them is opened below. */
export function AllRepos({ m, reload }: { m: Loaded<More>['data']; reload: () => void }) {
  const at = useLocation().query.get('repo'), [busy, setBusy] = useState(false), g = m?.github;
  if (!m) return null;
  const read = async () => { setBusy(true); await perform(() => act('access-read', {}), reload); setBusy(false); };
  return <Box icon={FolderGit2} title={g ? `${g.repos.length} repositories in ${g.org}` : 'Every repository'} about={g ? `Read from GitHub ${when(g.at)}, and once a day. Choose one to see and change who opens it.` : 'See who opens each repository of your organization, in one list.'}
    action={can('access-read') ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void read()}><RefreshCw className={busy ? 'animate-spin' : undefined} />{busy ? 'Reading' : g ? 'Read again' : 'Read them now'}</Button> : null}>
    {m.needs ? <Notice>GitHub does not let your company's app read who has each repository, so teams are shown as they were at the last sync. {m.needs}</Notice> : null}
    {g?.problems.length ? <Notice>{g.problems.slice(0, 3).join('. ')}{g.problems.length > 3 ? ` and ${g.problems.length - 3} more` : ''}</Notice> : null}
    {g ? <Listed items={g.repos} text={(r) => `${r.repo} ${r.teams.map((t) => t.team).join(' ')} ${r.people.map((p) => p.person ?? p.login).join(' ')}`} label="repositories" size={10} loose filter={{ label: 'Kind', of: (r) => (r.archived ? 'Archived' : r.private ? 'Private' : 'Public') }}>{(shown) => <ul className="divide-y rounded-lg border">{shown.map((r) => <li key={r.repo}><button type="button" aria-pressed={at === r.repo} onClick={() => setQuery('repo', r.repo)} className={`flex w-full cursor-pointer flex-wrap items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-muted/60 ${at === r.repo ? 'bg-primary/10' : ''}`}>
      <span className="min-w-40 flex-1 break-words font-medium">{r.repo.split('/')[1]}</span><span className="text-xs text-muted-foreground">{who(r)}</span>
      {r.people.some((p) => p.outside) ? <Badge variant="warning">Someone from outside</Badge> : null}{r.open ? <Badge variant="warning">No review needed</Badge> : null}<Badge variant="outline">{r.archived ? 'Archived' : r.private ? 'Private' : 'Public'}</Badge></button></li>)}</ul>}</Listed> : null}
    {m.timed.length ? <section className="grid gap-2"><h3 className="text-sm font-medium">Ends by itself</h3><Rows>{m.timed.map((t) => <Row key={t.repo + t.login} name={`${t.login} on ${t.repo}`} note={`Until ${t.until}`}><Badge variant="secondary">{LEVEL[t.level]}</Badge></Row>)}</Rows></section> : null}
  </Box>;
}
