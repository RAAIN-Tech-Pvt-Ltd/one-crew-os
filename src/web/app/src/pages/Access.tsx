// Who can open what, and why: documents, repositories, the Drive, staff records and people who leave. The company owner decides here.
import { useEffect, useState, type ReactNode } from 'react';
import { DatabaseBackup, FileText, FolderInput, FolderTree, HardDrive, KeyRound, Lock, LogOut, RefreshCw, ShieldCheck, Undo2, UserRound, Users } from 'lucide-react';
import { act, can, get, onHost, useApi, when } from '../api.ts';
import { ErrorState, Loader, LoadingState, Notice, PageHeader, perform, Section } from '../components/app.tsx';
import { Box, Row, Rows } from '../components/box.tsx';
import { FormAction } from '../components/forms.tsx';
import { Link } from '../components/Link.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { Accounts, AllRepos, DriveFolders, MyAccess, Requests, Suggestions, untilField, type More } from '../components/AccessMore.tsx';
import { RepoAccess } from '../components/RepoAccess.tsx';
import { ALL, fromPaths, Tree } from '../components/Tree.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Field, Input, NativeSelect } from '../components/ui/input.tsx';
import { download, LEVEL_WORDS, OnlyOnServer } from './Documents.tsx';

type Level = 'view' | 'edit' | 'manage';
interface Person { id: string; authority: string; department: string; teams: string[]; status: string; repos: { repo: string; level: string; why: string }[]; documents: { path: string; level: Level; why: string }[]; drive: { name: string; level: string }[]; jobs: boolean; runs: boolean }
interface Rule { id: string; path: string; words: string; level: Level; until?: string; by: string; at: string; over: boolean; mayEnd: boolean }
interface Data {
  me: string; owner: boolean; sees: boolean; mine: Person; rules: Rule[]; apart: string[]; decides: boolean; folders: string[]; to: { value: string; label: string }[];
  people?: string[]; leaving?: { id: string; decision?: string; ready: boolean }[]; check?: { at: number; found: string[]; problems: string[] } | null; repo?: string | null; drive?: boolean;
  staff?: { apart: boolean; files: string[]; changes: number; last?: { at: string; by: string; what: string } }; history?: { at: string; by: string; what: string; name: string }[];
  backups?: { on: boolean; made?: string; tested?: string; last?: { at: string; file: string; bytes: number }; problem?: string; files: { file: string; at: string }[] };
}
interface Step { do: string; words: string }
interface Plan { steps: Step[]; wide: string[]; others: { id: string; name: string; suggest?: string; place?: string }[]; notes: string[]; places: { key: string; name: string }[]; hash: string }
interface DriveReply { connected?: boolean; plan?: Plan; undo?: boolean; job?: { state: 'working' | 'done'; what: string; said?: string; failed?: string[] } }

const place = (path: string): string => path || 'All company documents';
const day = (at: string): string => at.slice(0, 10);

function Holds({ p, you }: { p: Person; you?: boolean }) {
  const none = (t: string) => <p className="text-sm text-muted-foreground">{t}</p>;
  return <div className="grid gap-5">
    <p className="text-sm text-muted-foreground">{p.authority.replaceAll('_', ' ')}{p.department ? `, ${p.department}` : ''}{p.teams.length ? `. GitHub teams: ${p.teams.join(', ')}` : ''}{p.status === 'active' ? '' : `. ${p.status}`}</p>
    <Section title="Documents" level={3}>{p.documents.length ? <Rows>{p.documents.map((d) => <Row key={d.path} name={place(d.path)} note={d.why}><Badge variant="secondary">{LEVEL_WORDS[d.level]}</Badge></Row>)}</Rows> : none(you ? 'None yet. Ask a company owner.' : 'None')}</Section>
    <Section title="Repositories on GitHub" level={3}>{p.repos.length ? <Rows>{p.repos.map((r) => <Row key={r.repo} name={r.repo} note={r.why}><Badge variant="secondary">{r.level}</Badge></Row>)}</Rows> : none('None')}</Section>
    {p.drive.length ? <Section title="Google Drive" level={3}><Rows>{p.drive.map((d) => <Row key={d.name} name={d.name}><Badge variant="secondary">{d.level === 'edit' ? 'Edit' : 'View'}</Badge></Row>)}</Rows></Section> : null}
    <Section title="This server" level={3}><Rows><Row name={p.runs ? 'Runs the company and the server' : 'Uses the company server'} /><Row name={p.jobs ? 'Runs their own jobs here' : 'No jobs of their own here'} /></Rows></Section>
  </div>;
}

const inside = (path: string, folder: string): boolean => folder === '' || path === folder || path.startsWith(`${folder}/`);
const LEVELS = [{ value: 'view', label: 'View: read, search and download' }, { value: 'edit', label: 'Edit: also change it and add documents' }, { value: 'manage', label: 'Manage: also move it and decide who else may open it' }];

/** The company's folders on the left, and beside them who opens the chosen one and what can be done with it. */
function Documents({ d, reload }: { d: Data; reload: () => void }) {
  const [chosen, setChosen] = useState<string>(ALL), paths = [...new Set([...d.folders, ...d.rules.map((r) => r.path), ...d.apart])].filter(Boolean).sort();
  const nodes = fromPaths(paths, 'All company documents'), at = nodes.some((n) => n.id === chosen) ? chosen : ALL, path = at === ALL ? '' : at, name = path.split('/').at(-1) || 'All company documents';
  const manages = d.decides && d.folders.includes(path), to = [...d.to].sort((a, b) => Number(a.value === 'everyone') - Number(b.value === 'everyone'));
  // Rules from above stop at the nearest private folder on the way.
  const wall = d.apart.filter((x) => inside(path, x)).sort((a, b) => b.length - a.length)[0], reaches = d.rules.filter((r) => inside(path, r.path) && (wall === undefined || inside(r.path, wall)));
  const here = reaches.filter((r) => r.path === path), above = reaches.filter((r) => r.path !== path), below = d.rules.filter((r) => r.path !== path && inside(r.path, path)), apart = d.apart.includes(path);
  const rule = (r: Rule) => <Row key={r.id} name={r.words.charAt(0).toUpperCase() + r.words.slice(1)} note={`${r.path === path ? '' : `Given on ${place(r.path)}. `}By ${r.by} on ${day(r.at)}${r.until ? `. ${r.over ? 'Ended' : 'Until'} ${r.until}` : ''}`}>
    <Badge variant={r.over ? 'warning' : 'secondary'}>{r.over ? 'Ended' : LEVEL_WORDS[r.level]}</Badge>
    {r.mayEnd && can('access-end') ? <FormAction action="access-end" confirm extra={{ id: r.id }} label={<>End<span className="sr-only"> {r.words} on {place(r.path)}</span></>} size="sm" variant="ghost" icon={LogOut} title={`End this for ${r.words}?`} submit="End it" onDone={reload} description={`They no longer open ${place(r.path)} by this rule. Another rule may still let them.`} fields={[]} /> : null}</Row>;
  return <Box icon={FileText} title="Who may open the company's documents" about="Nobody but the company owner opens a document until you allow it. Access to a folder counts for everything inside it, in the web app, the terminal, search and the chat.">
    <div className="grid gap-4 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Tree nodes={nodes} label="Company documents" value={at} onSelect={setChosen} className="max-h-[32rem] content-start overflow-y-auto rounded-lg border p-2" side={(n) => { const p = n.id === ALL ? '' : n.id, n2 = d.rules.filter((r) => r.path === p && !r.over).length; return <>{d.apart.includes(p) ? <Badge variant="warning"><Lock className="size-3" aria-hidden />Private</Badge> : null}{n2 ? <Badge variant="secondary">{n2} rule{n2 === 1 ? '' : 's'}</Badge> : null}</>; }} />
      <div className="grid content-start gap-4 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-2"><h3 className="min-w-0 flex-1 break-words font-medium">{name}{path.includes('/') ? <span className="block text-xs font-normal text-muted-foreground">{path}</span> : null}</h3>
          {manages ? <FormAction key={path} action="access-give" confirm extra={{ path }} label="Give access" variant="default" size="sm" icon={KeyRound} title={`Give access to ${name}`} submit="Give access" onDone={reload} description={path ? 'It counts for everything inside it too.' : 'This opens every company document, finance and people too, except private folders. Choose one folder on the left to open only that.'} fields={[
            { name: 'to', label: 'Who', kind: 'select', options: to }, { name: 'level', label: 'What they may do', kind: 'select', options: LEVELS }, untilField()]} /> : null}</div>
        <Section title="Who opens it" level={3}>{reaches.length ? <Rows>{[...here, ...above].map(rule)}</Rows> : <p className="text-sm text-muted-foreground">Only the company owner.</p>}
          {below.length ? <p className="text-xs text-muted-foreground">Folders inside it have {below.length} more rule{below.length === 1 ? '' : 's'} of their own.</p> : null}</Section>
        {manages && path ? <Section title="This folder" level={3}><ul className="grid gap-3 text-sm">
          <li className="flex flex-wrap items-center gap-3"><Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden /><p className="min-w-40 flex-1">{apart ? 'Private: people who open the folders above do not open this one.' : 'People who open the folder above open this one too. Make it private to stop that, as for payroll inside finance.'}</p>
            {apart ? <FormAction action="access-apart" confirm extra={{ path, on: false }} label="Stop keeping it private" size="sm" icon={ShieldCheck} title={`Stop keeping ${name} private?`} submit="Let them in" onDone={reload} description="Everyone who may open the folders above it can then open this one too." fields={[]} />
              : <FormAction action="access-apart" confirm extra={{ path, on: true }} label="Make private" size="sm" icon={ShieldCheck} title={`Make ${name} private?`} submit="Make it private" onDone={reload} description={above.length ? `These lose it, because they have it through a folder above: ${above.map((r) => r.words).join(', ')}. Those with access to ${name} itself keep it.` : `From now on, access to a folder above it does not open ${name}. Only people given access to ${name} itself, and the owner, open it.`} fields={[]} />}</li>
          <li className="flex flex-wrap items-start gap-3"><FolderInput className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden /><p className="min-w-40 flex-1">Give it another place or name. Links to it, and who may open it, follow. You see every file first.</p><Move key={path} from={path} folders={d.folders} done={() => { setChosen(ALL); reload(); }} /></li>
        </ul></Section> : null}
      </div>
    </div>
  </Box>;
}

interface MovePlan { from: string; to: string; files: { from: string; to: string }[]; links: string[]; settings: string[]; clash: string[]; hash: string }
function Move({ from, folders, done }: { from: string; folders: string[]; done: () => void }) {
  const up = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : ALL, was = from.split('/').at(-1)!;
  const [open, setOpen] = useState(false), [into, setInto] = useState(up), [name, setName] = useState(was), [plan, setPlan] = useState<MovePlan | null>(null), [error, setError] = useState('');
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}><FolderInput />Move or rename</Button>;
  const to = `${into === ALL ? '' : `${into}/`}${name.trim()}`, look = async () => { setError(''); setPlan(null); try { setPlan(await get<MovePlan>(`document-move?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)); } catch (e) { setError((e as Error).message); } };
  const places = fromPaths(folders.filter((f) => f && !inside(f, from) && !/\.[a-z0-9]{1,5}$/i.test(f)), 'All company documents');
  return <div className="grid w-full gap-3 rounded-lg border p-3">
    <Field label="Name" htmlFor="move-name"><Input id="move-name" value={name} onChange={(e) => { setName(e.target.value); setPlan(null); }} /></Field>
    <div className="grid gap-2"><p className="text-sm font-medium">In which folder</p><Tree nodes={places} label="Where it goes" value={into} onSelect={(x) => { setInto(x); setPlan(null); }} className="max-h-48 content-start overflow-y-auto rounded-lg border p-2" /></div>
    <p className="break-words text-xs text-muted-foreground">{from} becomes {to}</p>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {plan ? <><Notice tone="info">{plan.files.length} file{plan.files.length === 1 ? '' : 's'} move, {plan.links.length} document{plan.links.length === 1 ? ' has its' : 's have their'} links put right, {plan.settings.length} setting{plan.settings.length === 1 ? '' : 's'} follow. Nothing is deleted.</Notice>
      <pre tabIndex={0} aria-label="What moves" className="max-h-52 overflow-auto rounded-lg border bg-muted/50 p-3 text-xs">{plan.files.map((f) => `${f.from}  to  ${f.to}`).join('\n')}</pre>
      {plan.clash.length ? <Notice>Already there: {plan.clash.join(', ')}. Choose another name.</Notice> : null}</> : null}
    <div className="flex flex-wrap gap-2">{plan && !plan.clash.length ? <Button size="sm" onClick={() => void perform(() => act('document-move', { from: plan.from, to: plan.to, hash: plan.hash, confirm: true }), () => { setOpen(false); setPlan(null); done(); })}>Approve and move</Button> : <Button size="sm" disabled={!name.trim() || to === from} onClick={() => void look()}>Show what moves</Button>}<Button size="sm" variant="ghost" onClick={() => { setOpen(false); setPlan(null); }}>Cancel</Button></div>
  </div>;
}

function People({ d, m, reload }: { d: Data; m: More | undefined; reload: () => void }) {
  const [id, setId] = useState(d.me), data = useApi<Person>(`access-person?id=${encodeURIComponent(id)}`);
  return <>
    <Box icon={UserRound} title="What one person can open" about="Everything OneCrew knows they reach, and what gives it to them.">
      <Field label="Person" htmlFor="access-person"><NativeSelect id="access-person" className="max-w-md" value={id} onChange={(e) => setId(e.target.value)}>{d.people?.map((x) => <option key={x} value={x}>{x}</option>)}</NativeSelect></Field>
      <Loader loaded={data}>{(p) => <Holds p={p} />}</Loader>
    </Box>
    {m ? <Suggestions m={m} only={(x) => x.person === id} title={`Suggested for ${id}`} reload={() => { reload(); data.reload(); }} /> : null}
    {m ? <Accounts m={m} reload={reload} /> : null}
    <Box icon={LogOut} title="Someone is leaving" about="It takes an approval. Then their open work passes on, their GitHub teams, repositories, Drive folders, rules and jobs end, and each is asked again to be sure."
      action={d.owner ? <FormAction action="offboard-start" confirm label="Start" icon={LogOut} title="Someone is leaving" submit="Start" onDone={reload} description="Nothing ends yet: this makes a decision that waits for an approval." fields={[{ name: 'id', label: 'Who leaves', kind: 'select', options: (d.people ?? []).filter((x) => x !== d.me) }, { name: 'transferTo', label: 'Their open work passes to', kind: 'select', options: [{ value: '', label: 'Nobody yet' }, ...(d.people ?? []).map((x) => ({ value: x, label: x }))] }]} /> : null}>
      {d.leaving?.length ? <Rows>{d.leaving.map((x) => <Row key={x.id} name={x.id} note={x.ready ? `${x.decision} is approved` : `${x.decision ?? 'No decision'} waits for an approval`}>
        {x.ready ? <FormAction action="offboard-finish" confirm extra={{ id: x.id }} label="Finish" size="sm" variant="default" icon={LogOut} title={`End everything ${x.id} can open?`} submit="End it" onDone={reload} description="On GitHub and in the Drive it counts at once. Files and history stay." fields={[]} /> : <Button size="sm" variant="outline" asChild><Link to="/decisions">Open Decisions</Link></Button>}</Row>)}</Rows> : <p className="text-sm text-muted-foreground">Nobody is leaving.</p>}
    </Box>
  </>;
}

const GROUPS: [string, string][] = [['make', 'New folders'], ['use', 'Folders already there'], ['rename', 'New names'], ['move', 'Folders that move'], ['end', 'Sharing that ends'], ['share', 'Sharing that begins']];
function Drive() {
  const [places, setPlaces] = useState<Record<string, string>>({}), [close, setClose] = useState(true), [r, setR] = useState<DriveReply | null>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    get<DriveReply>(`access-drive?close=${close ? 1 : 0}&places=${encodeURIComponent(JSON.stringify(places))}`).then((x) => { if (live) setR(x); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [places, close, tick]);
  const again = () => setTick((t) => t + 1), working = r?.job?.state === 'working';
  useEffect(() => { if (!working) return; const t = setInterval(again, 3000); return () => clearInterval(t); }, [working]);
  const about = 'OneCrew keeps everything of its own inside one folder named OneCrew OS, and shares each folder in it with the people who need it. You see every change first, and nothing is deleted.';
  if (error) return <ErrorState message={error} onRetry={again} />;
  if (!r) return <LoadingState />;
  if (r.connected === false) return <Box icon={HardDrive} title="Google Drive" about={about}><p className="text-sm text-muted-foreground">Not connected. <Link to="/connections" className="underline">Connect it on the Connections page</Link>.</p></Box>;
  const plan = r.plan, apply = async () => { if (plan) await perform(() => act('drive-apply', { hash: plan.hash, places, close, confirm: true }), again); };
  return <Box icon={FolderTree} title="Put the Drive in order" about={about} action={<Button variant="outline" onClick={() => { setR(null); again(); }}><RefreshCw />Look again</Button>}>
    {working ? <Notice tone="info">{r.job!.what}. It takes a few minutes; you can leave this page.</Notice> : null}
    {r.job?.state === 'done' ? <Notice tone={r.job.failed?.length ? 'warning' : 'info'}>{r.job.said}{r.job.failed?.length ? <ul className="mt-1 list-disc pl-4">{r.job.failed.slice(0, 20).map((f) => <li key={f}>{f}</li>)}</ul> : null}</Notice> : null}
    {plan ? <>
      {plan.wide.length ? <Notice>The company folder itself is shared with {plan.wide.join(', ')}. In Google Drive that opens everything inside it, Restricted too.<label className="mt-2 flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary" checked={close} onChange={(e) => setClose(e.target.checked)} />End that sharing</label></Notice> : null}
      {plan.others.length ? <Section title="Your own folders beside it" level={3}><p className="text-sm text-muted-foreground">They stay as they are unless you choose a place for them. A folder that moves keeps its files and links.</p>
        <Rows>{plan.others.map((o) => <Row key={o.id} name={o.name} {...(o.suggest && !places[o.id] ? { note: `Suggested: ${plan.places.find((x) => x.key === o.suggest)?.name ?? o.suggest}` } : {})}>
          <NativeSelect aria-label={`Place for ${o.name}`} className="w-full sm:w-72" value={places[o.id] ?? ''} onChange={(e) => setPlaces((p) => { const { [o.id]: _, ...rest } = p; return e.target.value ? { ...rest, [o.id]: e.target.value } : rest; })}><option value="">Leave it where it is</option>{plan.places.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</NativeSelect></Row>)}</Rows></Section> : null}
      {GROUPS.map(([k, title]) => { const all = plan.steps.filter((s) => s.do === k); return all.length ? <details key={k} className="rounded-lg border" open={all.length <= 8 || k === 'move' || k === 'end'}><summary className="cursor-pointer px-3 py-2.5 text-sm font-medium">{title} ({all.length})</summary><ul className="grid list-disc gap-1 border-t py-2.5 pl-8 pr-3 text-sm">{all.map((s, i) => <li key={i} className="break-words">{s.words}</li>)}</ul></details> : null; })}
      {plan.notes.map((n) => <p key={n} className="text-sm text-muted-foreground">{n}.</p>)}
      {plan.steps.length ? <div><Button onClick={() => void apply()}>Approve {plan.steps.length} change{plan.steps.length === 1 ? '' : 's'}</Button></div> : <Notice tone="info">The Drive is as it should be: nothing to change.</Notice>}
    </> : null}
    {r.undo && !working ? <div><FormAction action="drive-undo" confirm label="Put names and places back" size="sm" icon={Undo2} title="Put folder names and places back?" submit="Put back" onDone={again} description="Folders go back to where they were, with the names they had. Who may open them stays as it is now." fields={[]} /></div> : null}
  </Box>;
}

function Staff({ d, reload }: { d: Data; reload: () => void }) {
  const s = d.staff!, b = d.backups!;
  return <>
    <Box icon={Users} title="Staff records" about="Who works here, their roles and approvals, and what they may open." action={d.owner && s.files.length ? <FormAction action="staff-move" confirm label={s.apart ? 'Take them out' : 'Move them to this server'} variant="default" icon={ShieldCheck} title="Take staff records out of the repository?" submit="Move them" onDone={reload}
      description={<>These files leave the company repository{d.repo ? ` ${d.repo}` : ''} and are kept in this server's closed folder: {s.files.join(', ')}. The repository's history still holds what was there before. A computer with a copy of the repository no longer has the list of people; it uses this server for it.</>} fields={[]} /> : null}>
      {s.apart ? <Notice tone="info">Kept by this server, outside every repository. {s.changes} change{s.changes === 1 ? '' : 's'} on record{s.last ? `; the last by ${s.last.by} on ${day(s.last.at)}` : ''}.</Notice> : <Notice>They are in the company repository, where everyone who can open it reads them.</Notice>}
      {d.history?.length ? <details className="rounded-lg border"><summary className="cursor-pointer px-3 py-2.5 text-sm font-medium">What changed</summary><ul className="divide-y border-t">{d.history.map((h, i) => <Row key={i} name={h.what} note={`${h.by}, ${when(h.at)}: ${h.name}`} />)}</ul></details> : null}
    </Box>
    <Box icon={DatabaseBackup} title="Backups" about="Every day: staff records with their history, hours and leave. They are locked with a key this server does not have, and the last 14 are kept."
      action={d.owner ? <FormAction action="backup-start" confirm label={b.on ? 'New recovery key' : 'Switch on'} variant={b.on ? 'outline' : 'default'} icon={KeyRound} title={b.on ? 'Make a new recovery key?' : 'Switch backups on?'} submit={b.on ? 'Make a new key' : 'Switch on'} onDone={reload} description={b.on ? 'Backups from now on need the new key. Keep the old one for the backups made before.' : 'You get a recovery key, shown once. Keep it in a password manager: without it nobody can open a backup.'} fields={[]} /> : null}>
      {!b.on ? <Notice>Off. If this server's disk is lost, so are the records only it has.</Notice> : <>
        {b.problem ? <Notice>The last backup did not work: {b.problem}</Notice> : null}
        {b.tested ? <Notice tone="info">A restore was tested on {day(b.tested)}.</Notice> : <Notice>Not tested yet. Press Test a restore to be sure your key opens them.</Notice>}
        {b.files.length ? <Rows>{b.files.slice(0, 5).map((f) => <Row key={f.file} name={f.at.replace('T', ' ').replace('Z', ' UTC')}>{d.owner ? <Button size="sm" variant="ghost" onClick={() => void download(`access-backup?file=${encodeURIComponent(f.file)}`)}>Download<span className="sr-only"> the backup of {f.at}</span></Button> : null}</Row>)}</Rows> : <p className="text-sm text-muted-foreground">No backup yet.</p>}
        <p className="text-xs text-muted-foreground">Download one now and then to keep it away from this server. To restore, run onecrew host restore with the file on the server.</p>
        {d.owner ? <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void perform(() => act('backup-now', {}), reload)}><DatabaseBackup />Back up now</Button>
          <FormAction action="backup-test" label="Test a restore" size="sm" icon={ShieldCheck} title="Test a restore" submit="Test" onDone={reload} description="Opens the newest backup with your key and checks every part. Nothing here changes, and the key is not kept." fields={[{ name: 'key', label: 'Recovery key', kind: 'password', required: true }]} /></div> : null}
      </>}
    </Box>
  </>;
}

function Checked({ d, reload }: { d: Data; reload: () => void }) {
  const c = d.check;
  const go: ReactNode = can('access-check') ? <Button variant="outline" onClick={() => void perform(() => act('access-check', {}), reload)}><RefreshCw />Check now</Button> : null;
  return <Box icon={ShieldCheck} title={!c ? 'Not checked yet' : c.found.length ? `${c.found.length} thing${c.found.length === 1 ? '' : 's'} to look at` : c.problems.length ? 'Not everything was checked' : 'Nothing differs from what you decided'} about={`GitHub and Google Drive are compared with your rules once a day, for changes made outside OneCrew.${c ? ` Last: ${when(c.at)}.` : ''}`} action={go}>
    {c && (c.found.length || c.problems.length) ? <Rows>{[...c.found, ...c.problems].map((f) => <Row key={f} name={f} />)}</Rows> : null}
  </Box>;
}

export function AccessPage() {
  const header = <PageHeader icon={KeyRound} title="Access" description="Who can open what in the company, and why." />;
  if (!onHost) return <>{header}<OnlyOnServer what="Access is" path="/access" /></>;
  return <>{header}<Read /></>;
}
function Read() {
  const data = useApi<Data>('access'), more = useApi<More>(data.data?.sees ? 'access-more' : null), m = more.data, again = () => { data.reload(); more.reload(); };
  return <Loader loaded={data}>{(d) => <PageTabs label="Parts of access" tabs={[
    { id: 'overview', label: 'Overview', content: () => <>{m ? <Requests m={m} reload={again} /> : null}{d.sees ? <Checked d={d} reload={again} /> : null}{m ? <Suggestions m={m} reload={again} /> : null}<MyAccess /><Box icon={UserRound} title="What you can open" about="And what gives it to you."><Holds p={d.mine} you /></Box></> },
    { id: 'documents', label: 'Documents', show: d.sees || d.decides, content: () => <Documents d={d} reload={data.reload} /> },
    { id: 'people', label: 'People', show: d.sees, content: () => <People d={d} m={m} reload={again} /> },
    { id: 'github', label: 'GitHub', show: d.mine.runs, content: () => <><AllRepos m={m} reload={again} />{m ? <Suggestions m={m} only={(x) => x.where === 'GitHub'} title="Suggested on GitHub" reload={again} /> : null}<RepoAccess people={m?.accounts.map((x) => x.id) ?? []} changed={more.reload} /></> },
    { id: 'drive', label: 'Google Drive', show: d.owner, content: () => <>{m?.drive ? <><DriveFolders m={m} to={d.to} reload={again} /><Suggestions m={m} only={(x) => x.where === 'Google Drive'} title="Suggested in the Drive" reload={again} /></> : null}<Drive /></> },
    { id: 'staff', label: 'Staff records', show: d.sees, content: () => <Staff d={d} reload={data.reload} /> },
  ]} />}</Loader>;
}
