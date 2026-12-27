// The work pages: Projects (start, stop, logs), Work map (claim, note, done) and Coding agents (sessions, approvals, rules).
import { useEffect, useState } from 'react';
import { Bot, ChevronRight, Copy, ExternalLink, FileDiff, FolderGit2, KanbanSquare, MessageSquare, Play, RotateCw, ScrollText, ShieldQuestion, Square, SquareCode, StickyNote, Check, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { act, get, useApi, when, can } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { navigate } from '../router.ts';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Dialog, DialogTitle, SheetContent } from '../components/ui/dialog.tsx';
import { Input, Textarea } from '../components/ui/input.tsx';
import { Switch, Table, TBody, TD, TH, THead, TR } from '../components/ui/misc.tsx';
import { FormAction } from '../components/forms.tsx';
import { Listed } from '../components/list.tsx';
import { Diff } from '../components/Diff.tsx';
import { StartSession } from './Session.tsx';
import { Confirm } from '../components/Confirm.tsx';
import { usePanel } from '../components/SidePanel.tsx';
import { EmptyState, Loader, Notice, PageHeader, Section, StatCard, Stats, perform } from '../components/app.tsx';

/** Text read on demand, such as a log or a diff, shown in a monospace box. */
function Lazy({ load, empty }: { load: () => Promise<string>; empty: string }) {
  const [text, setText] = useState<string | null>(null);
  if (text === null) { void load().then((t) => setText(t || empty), (e: Error) => setText('Not read: ' + e.message)); return <p className="text-sm text-muted-foreground">Loading…</p>; }
  return <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border bg-[#0b0f14] p-3 font-mono text-xs leading-relaxed text-[#d6dde6]">{text}</pre>;
}
export { Lazy };

// Projects ----------------------------------------------------------------------------------------------------------

interface Project { name: string; dir: string }
interface Entry { name: string; state: string; exitCode?: number; startedAt?: string; /** The first address it printed. */ address?: string }

export function ProjectsPage() {
  const data = useApi<{ projects: Project[]; entries: Entry[] }>('status');
  const [ask, setAsk] = useState<{ p: string; what: 'stop' | 'restart' } | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  return (
    <>
      <PageHeader icon={FolderGit2} title="Projects" description="The apps and services in this workspace. Start, stop and restart them, and read their logs." />
      <Loader loaded={data}>{({ projects, entries }) => {
        if (!projects.length) return <Card><EmptyState icon={FolderGit2} title="No projects found in this workspace" action={<Button onClick={() => navigate('/setup')}>Set up this workspace</Button>}>Setup finds the apps and services in the repository.</EmptyState></Card>;
        const running = entries.filter((e) => e.state === 'running').length;
        return <>
          <Stats><StatCard label="Projects" value={projects.length} icon={FolderGit2} /><StatCard label="Running" value={running} tone={running ? 'success' : undefined} /><StatCard label="Stopped" value={projects.length - running} /><StatCard label="Need attention" value={entries.filter((e) => e.state === 'lost' || (e.state === 'exited' && e.exitCode)).length} /></Stats>
          <Card className="overflow-hidden"><Listed items={projects} text={(p) => `${p.name} ${p.dir}`} label="projects" filter={{ label: 'State', of: (p) => entries.find((x) => x.name === p.name)?.state ?? 'stopped' }}>{(shown) => <Table>
            <THead><TR className="hover:bg-transparent"><TH>Project</TH><TH className="hidden sm:table-cell">State</TH><TH className="hidden sm:table-cell">Since</TH><TH className="text-right">Actions</TH></TR></THead>
            <TBody>{shown.map((p) => {
              const e = entries.find((x) => x.name === p.name);
              const state = e?.state ?? 'stopped';
              const failed = state === 'lost' || (state === 'exited' && Boolean(e?.exitCode));
              return (
                <TR key={p.name}>
                  <TD><div className="flex items-center gap-3"><span className={cn('size-2 rounded-full', state === 'running' ? 'bg-success' : failed ? 'bg-destructive' : 'bg-muted-foreground/40')} aria-hidden /><div><div className="font-medium">{p.name}</div><div className="max-w-[9rem] truncate font-mono text-xs text-muted-foreground sm:max-w-none" title={p.dir}>{p.dir}</div><div className="mt-1 sm:hidden"><Badge variant={failed ? 'destructive' : toneOf(state)} className="capitalize">{state === 'exited' && e?.exitCode ? `exited with ${e.exitCode}` : state}</Badge></div></div></div></TD>
                  <TD className="hidden sm:table-cell"><Badge variant={failed ? 'destructive' : toneOf(state)} className="capitalize">{state === 'exited' && e?.exitCode ? `exited with ${e.exitCode}` : state}</Badge></TD>
                  <TD className="hidden text-muted-foreground sm:table-cell">{e?.startedAt ? when(e.startedAt) : '—'}</TD>
                  <TD><div className="flex flex-wrap justify-end gap-1.5">
                    {state === 'running' ? <>
                      {e?.address ? <Button size="sm" asChild><a href={e.address} target="_blank" rel="noreferrer" aria-label={`Open ${p.name} in a new tab`}><ExternalLink />Open</a></Button> : null}
                      <Button size="sm" variant="outline" onClick={() => setAsk({ p: p.name, what: 'restart' })}><RotateCw />Restart</Button>
                      <Button size="sm" variant="outline" onClick={() => setAsk({ p: p.name, what: 'stop' })}><Square />Stop</Button>
                    </> : <Button size="sm" onClick={() => void perform(() => act('start', { project: p.name }), data.reload)}><Play />Start</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setLogs(p.name)}><ScrollText />Logs</Button>
                  </div></TD>
                </TR>);
            })}</TBody>
          </Table>}</Listed></Card>
        </>;
      }}</Loader>
      {ask ? <Confirm title={ask.what === 'stop' ? `Stop ${ask.p}?` : `Restart ${ask.p}?`} body={ask.what === 'stop' ? 'It stops serving until you start it again.' : 'It is stopped first, then started again.'} button={ask.what === 'stop' ? 'Stop' : 'Restart'} destructive={ask.what === 'stop'}
        onConfirm={() => perform(() => ask.what === 'stop' ? act('stop', { names: [ask.p], confirm: true }) : act('restart', { project: ask.p, confirm: true }), data.reload)} onClose={() => setAsk(null)} /> : null}
      <Dialog open={Boolean(logs)} onOpenChange={(o) => { if (!o) setLogs(null); }}>
        {logs ? <SheetContent className="max-w-3xl" aria-describedby={undefined}><DialogTitle className="text-lg font-semibold">Logs of {logs}</DialogTitle><p className="-mt-2 text-sm text-muted-foreground">The last 200 lines it printed.</p>
          <Lazy load={async () => (await get<{ lines: string[] }>('logs?n=200&name=' + encodeURIComponent(logs))).lines.join('\n')} empty="Nothing printed yet." /></SheetContent> : null}
      </Dialog>
    </>
  );
}

// Work map ----------------------------------------------------------------------------------------------------------

interface WorkItem { id: string; title: string; status: string; priority: string | number; claim?: { session: string; agent: string }; dependsOn: string[]; blockedReason?: string }

function WorkSheet({ it, onClose, onDone }: { it: WorkItem; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [force, setForce] = useState('');
  const ours = it.claim?.session === 'web';
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent aria-describedby={undefined}>
        <div className="pr-6"><p className="font-mono text-xs text-muted-foreground">{it.id}</p><DialogTitle className="text-lg font-semibold leading-snug">{it.title}</DialogTitle></div>
        <div className="flex flex-wrap gap-2"><Badge variant={toneOf(it.status)} className="capitalize">{it.status}</Badge><Badge variant="outline">Priority {it.priority}</Badge>{it.claim ? <Badge variant="info">{ours ? 'Claimed by you here' : `Held by ${it.claim.agent}`}</Badge> : <Badge>Not claimed</Badge>}</div>
        {it.blockedReason ? <Notice>{it.blockedReason}</Notice> : null}
        {it.dependsOn.length ? <p className="text-sm text-muted-foreground">Waits on {it.dependsOn.join(', ')}.</p> : null}
        {!can('work-claim') ? <p className="text-sm text-muted-foreground">Claim it and record progress from OneCrew OS on your own computer.</p> : !it.claim ? <Button className="w-fit" onClick={() => void perform(() => act('work-claim', { id: it.id }), onDone)}><Check />Claim it</Button>
          : !ours ? <Button variant="outline" className="w-fit" onClick={() => void perform(() => act('work-claim', { id: it.id, take: true, confirm: true }), onDone)}>Take it over from {it.claim.agent}</Button> : null}
        {can('work-note') ? <Section title="Note on progress"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed, what is next" /><Button variant="outline" size="sm" className="w-fit" disabled={!note.trim()} onClick={() => void perform(() => act('work-note', { id: it.id, text: note }), () => { setNote(''); onDone(); })}><StickyNote />Add the note</Button></Section> : null}
        {can('work-done') ? <Section title="Mark done"><p className="text-sm text-muted-foreground">The checks run first. Fill this in only if they cannot pass; the reason is recorded.</p>
          <Input value={force} onChange={(e) => setForce(e.target.value)} placeholder="Why it is done anyway (optional)" />
          <Button size="sm" className="w-fit" onClick={() => void perform(() => act('work-done', { id: it.id, force }), () => { onDone(); onClose(); })}>Mark done</Button></Section> : null}
      </SheetContent>
    </Dialog>
  );
}

function AddWork({ label, variant, onDone }: { label: string; variant?: 'default' | 'outline'; onDone: () => void }) {
  return <FormAction action="work-add" label={label} variant={variant} title="Add work" submit="Add" onDone={onDone}
    fields={[
      { name: 'title', label: 'What needs doing', required: true },
      { name: 'priority', label: 'Priority', kind: 'select', required: true, value: '2', options: [{ value: '0', label: 'P0, now' }, { value: '1', label: 'P1, next' }, { value: '2', label: 'P2, normal' }, { value: '3', label: 'P3, later' }] },
      { name: 'due', label: 'Due', kind: 'date' },
      { name: 'labels', label: 'Labels', hint: 'Separated by commas' },
    ]} />;
}

export function WorkPage() {
  const data = useApi<{ items: WorkItem[]; next?: { item?: { id: string; title: string } }; /** Why this person may not read it, on a company server. */ closed?: string }>('work');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader icon={KanbanSquare} title="Tasks" description="Open work, who holds each item, and what to pick up next." actions={data.data?.closed || !data.data?.items.length ? null : <AddWork label="Add work" variant="default" onDone={data.reload} />} />
      <Loader loaded={data}>{({ items, next, closed }) => {
        if (closed) return <Card><EmptyState icon={KanbanSquare} title="The work map is not open to you">{closed}</EmptyState></Card>;
        if (!items.length) return <Card><EmptyState icon={KanbanSquare} title="Nothing open in the work map" action={<AddWork label="Add the first item" variant="default" onDone={data.reload} />}>{can('work-add') ? 'Work items keep people and coding agents from doing the same thing twice.' : 'Work is added from OneCrew OS on your own computer, in the company repository, and shown here for everyone.'}</EmptyState></Card>;
        const columns = [['Ready', items.filter((i) => !i.claim && i.status !== 'blocked')], ['In progress', items.filter((i) => i.claim && i.status !== 'blocked')], ['Blocked', items.filter((i) => i.status === 'blocked')]] as const;
        const item = items.find((i) => i.id === open);
        return <>
          {next?.item ? <button onClick={() => setOpen(next.item!.id)} className="mb-5 flex w-full cursor-pointer items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-left"><span className="rounded-md bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">Next</span><span className="font-medium">{next.item.title}</span><span className="font-mono text-xs text-muted-foreground">{next.item.id}</span><ChevronRight className="ml-auto size-4 text-muted-foreground" /></button> : null}
          <div className="grid gap-4 @3xl:grid-cols-3">{columns.map(([name, list]) => (
            <section key={name} className="flex flex-col gap-3 rounded-xl bg-muted/50 p-3" aria-label={name}>
              <h2 className="flex items-center gap-2 px-1 text-sm font-medium">{name}<span className="rounded-full bg-card px-2 text-xs text-muted-foreground">{list.length}</span></h2>
              <Listed items={list} text={(it) => `${it.id} ${it.title} P${it.priority}`} label={`${name.toLowerCase()} items`} size={15} loose>{(shown) => <div className="grid gap-3">{shown.map((it) => (
                <button key={it.id} onClick={() => setOpen(it.id)} className="cursor-pointer rounded-lg border bg-card p-3 text-left shadow-xs transition-shadow hover:shadow-md">
                  <div className="font-medium leading-snug">{it.title}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span className="font-mono">{it.id}</span><Badge variant="outline">P{it.priority}</Badge>{it.claim ? <span className="flex items-center gap-1"><Bot className="size-3" aria-hidden />{it.claim.session === 'web' ? 'you' : it.claim.agent}</span> : null}</div>
                </button>))}</div>}</Listed>
              {!list.length ? <p className="px-1 py-4 text-center text-xs text-muted-foreground">Nothing here</p> : null}
            </section>))}</div>
          {item ? <WorkSheet it={item} onClose={() => setOpen(null)} onDone={data.reload} /> : null}
        </>;
      }}</Loader>
    </>
  );
}

// Coding agents -----------------------------------------------------------------------------------------------------

interface Approval { session: string; workspace?: string; tool: string; here?: boolean; name?: string; provider: string; account: string; tier?: string; detail?: string }
interface Rule { id: string; text: string; state: string; reach: string; sets: string[]; until?: string }
/** The uncommitted files of a session's folder, each opening what changed in it. */
function ChangedFiles({ session, onClose }: { session: Session; onClose: () => void }) {
  const { files, paths = [], more } = session.changed;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}><SheetContent className="max-w-3xl" aria-describedby={undefined}>
      <DialogTitle className="text-lg font-semibold">Uncommitted files of {session.title || 'this session'}</DialogTitle>
      <ul aria-label="Files" className="grid gap-2">{files.map((f, i) => <ChangedFile key={f} id={session.id} name={f} path={paths[i]} />)}</ul>
      {more ? <p className="text-sm text-muted-foreground">And {more} more. Commit or undo some to see the rest.</p> : null}
    </SheetContent></Dialog>
  );
}
function ChangedFile({ id, name, path }: { id: string; name: string; path?: string }) {
  const [open, setOpen] = useState(false);
  if (!path) return <li className="font-mono text-xs">{name}</li>;
  return <li><Button size="sm" variant="ghost" className="max-w-full font-mono text-xs" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight className={cn('transition-transform', open && 'rotate-90')} /><span className="truncate">{name}</span></Button>
    {open ? <Diff from={`sessions?id=${encodeURIComponent(id)}&file=${encodeURIComponent(path)}`} /> : null}</li>;
}

interface Session { id: string; title?: string; provider: string; account: string; state: string; project: string; asks?: string; resume?: string; context: { model?: string; asked?: string; said?: string; parent?: { id: string; why: string }; children?: { id: string; provider: string; why: string }[] }; agents: { title: string; state: string; steps: number }[]; changed: { files: string[]; paths?: string[]; more: number } }

export function AgentsPage() {
  const sessions = useApi<{ sessions: Session[] }>('sessions');
  const approvals = useApi<{ approvals: Approval[] }>('approvals');
  const rules = useApi<{ rules: Rule[] }>('rules');
  const reload = () => { sessions.reload(); approvals.reload(); rules.reload(); };
  const [allow, setAllow] = useState<Approval | null>(null);
  const { panel, open } = usePanel();
  const shown = panel?.kind === 'session' ? panel.id : undefined;
  const talk = (id: string) => open({ kind: 'session', id });
  const started = (id: string) => { talk(id); reload(); };
  // The list follows what the open conversation and running sessions do.
  const running = sessions.data?.sessions.some((s) => s.state === 'running') === true;
  useEffect(() => { reload(); }, [shown]);
  useEffect(() => { if (!running && !shown) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [running, shown]);
  const [files, setFiles] = useState('');
  const [removing, setRemoving] = useState<Session>();
  const filesOf = sessions.data?.sessions.find((x) => x.id === files);
  return (
    <>
      <PageHeader icon={SquareCode} title="Agents" description="Agent sessions in this workspace, what waits for your answer, and the rules every session is told." actions={sessions.data?.sessions.length ? <StartSession variant="default" onStarted={started} /> : null} />
      {approvals.data?.approvals.length ? <div className="mb-6 grid gap-3">{approvals.data.approvals.map((a) => (
        <Card key={a.session + a.tool} className="border-warning/40 bg-warning/5"><CardHeader><div className="flex items-start gap-3"><ShieldQuestion className="mt-0.5 size-5 text-warning" aria-hidden /><div className="flex-1"><CardTitle>{a.provider} wants to use {a.tool}</CardTitle><CardDescription>Session {a.session.slice(0, 8)} · {a.account}{a.here === false ? ` · in ${a.name}` : ''}{a.tier ? ` · ${a.tier}` : ''}</CardDescription></div>
          <div className="flex gap-2"><Button size="sm" onClick={() => setAllow(a)}>Allow</Button><Button size="sm" variant="outline" onClick={() => void perform(() => act('approve', { session: a.session, workspace: a.workspace, answer: 'no', confirm: true }), reload)}>Deny</Button></div></div></CardHeader>
          {a.detail ? <CardContent className="pt-3"><pre className="whitespace-pre-wrap rounded-lg border bg-card p-3 font-mono text-xs">{a.detail}</pre></CardContent> : null}</Card>))}</div> : null}
      <div className="grid items-start gap-6 @5xl:grid-cols-[1fr_380px]">
        <Loader loaded={sessions}>{({ sessions: list }) => list.length ? <Listed items={list} text={(s) => `${s.title ?? ''} ${s.provider} ${s.account} ${s.project} ${s.context.model ?? ''} ${s.context.asked ?? ''}`} label="sessions" size={10} filter={{ label: 'State', of: (s) => s.state }} loose>{(some) => <div className="grid gap-4">{some.map((s) => (
          <Card key={s.id} className={cn(shown === s.id && 'border-primary ring-1 ring-primary')}>
            <CardHeader><div className="flex items-start gap-3"><span className={cn('grid size-9 place-items-center rounded-lg', s.state === 'running' ? 'bg-success/12 text-success' : 'bg-muted text-muted-foreground')}><Bot className="size-5" aria-hidden /></span>
              <div className="min-w-0 flex-1"><CardTitle>{s.title || `${s.provider} session`}</CardTitle><CardDescription>{s.provider} · {s.account} · {s.project === '.' ? 'the workspace' : s.project}{s.context.model ? ` · ${s.context.model}` : ''}</CardDescription></div>
              <Badge variant={toneOf(s.state)} className="capitalize">{s.state}</Badge></div></CardHeader>
            <CardContent className="grid gap-3 pt-3 text-sm">
              {s.context.asked ? <p><span className="text-muted-foreground">Asked: </span>{s.context.asked}</p> : null}
              {s.context.said ? <p className="text-muted-foreground">Said: {s.context.said}</p> : null}
              {s.asks ? <Notice>Waits for your answer: {s.asks}</Notice> : null}
              {s.context.parent ? <p className="text-xs text-muted-foreground">Does a task for {s.context.parent.id}: {s.context.parent.why}</p> : null}
              {s.context.children?.length ? <p className="text-xs text-muted-foreground">Handed tasks to {s.context.children.map((c) => `${c.provider} (${c.why})`).join('; ')}</p> : null}
              {s.agents.length ? <ul className="grid gap-1">{s.agents.map((g, i) => <li key={i} className="flex items-center gap-2 text-xs"><Badge variant={toneOf(g.state)}>{g.state}</Badge>{g.title}<span className="ml-auto text-muted-foreground">{g.steps} steps</span></li>)}</ul> : null}
              {s.changed.files.length ? <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setFiles(s.id)}><FileDiff />{s.changed.files.length + s.changed.more} uncommitted {s.changed.files.length + s.changed.more === 1 ? 'file' : 'files'} in its folder</Button> : null}
            </CardContent>
            <CardFooter>{s.resume ? <><code className="truncate font-mono text-xs text-muted-foreground">{s.resume}</code>
              <Button size="sm" variant="ghost" onClick={async () => { await navigator.clipboard.writeText(s.resume!); toast.success('Copied the command'); }}><Copy />Copy</Button></> : null}
              <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label={`Delete ${s.title || 'this session'}`} disabled={s.state === 'running'} onClick={() => setRemoving(s)}><Trash2 /></Button>
              <Button size="sm" variant="outline" aria-pressed={shown === s.id} onClick={() => talk(s.id)}><MessageSquare />{s.resume ? 'Continue' : 'Open'}</Button></CardFooter>
          </Card>))}</div>}</Listed> : <Card><EmptyState icon={SquareCode} title="No agent sessions yet" action={<StartSession variant="default" onStarted={started} />}>Sessions you start in OneCrew show here with what they changed.</EmptyState></Card>}</Loader>
        <Card><CardHeader><CardTitle>Your rules</CardTitle><CardDescription>Told to every session you start, after the repository's own rules. Kept outside every repository.</CardDescription></CardHeader>
          <CardContent className="grid gap-2 pt-3">
            <Loader loaded={rules}>{({ rules: list }) => list.length ? <Listed items={list} text={(r) => `${r.id} ${r.text} ${r.reach} ${r.state}`} label="rules" size={10} loose>{(shown) => <ul className="divide-y rounded-lg border">{shown.map((r) => (
              <li key={r.id} className="flex items-start gap-3 p-3 text-sm"><div className="min-w-0 flex-1"><p className={cn(r.state !== 'on' && 'text-muted-foreground')}>{r.text}</p><p className="mt-1 text-xs text-muted-foreground">{r.id} · {r.reach}{r.until ? ` · ${r.until}` : ''}</p></div>
                {r.state === 'expired' ? <Badge>expired</Badge> : <Switch checked={r.state === 'on'} aria-label={(r.state === 'on' ? 'Turn off ' : 'Turn on ') + r.id} onCheckedChange={(on) => void perform(() => act('rule', { id: r.id, on }), reload)} />}</li>))}</ul>}</Listed>
              : <p className="text-sm text-muted-foreground">No rules yet.</p>}</Loader>
            <div><FormAction action="rule-add" label="Add a rule" title="Add a rule" submit="Add" onDone={rules.reload} description="Told to every session it reaches, from its next request. The repository's own rules come first."
              fields={[
                { name: 'text', label: 'Rule', kind: 'area', required: true },
                { name: 'agent', label: 'For', kind: 'select', options: [{ value: '', label: 'Every agent' }, { value: 'claude', label: 'Claude' }, { value: 'codex', label: 'Codex' }, { value: 'gemini', label: 'Gemini' }, { value: 'opencode', label: 'OpenCode' }] },
                { name: 'here', label: 'Only in this repository', kind: 'check' },
                { name: 'until', label: 'Ends on', kind: 'date' },
              ]} /></div>
          </CardContent></Card>
      </div>
      {allow ? <Confirm title={`Allow ${allow.tool}?`} body={`The ${allow.provider} session ${allow.session.slice(0, 8)}${allow.here === false ? ` in ${allow.name}` : ''} can then use it. Remembering this answer stays in the terminal.`} button="Allow"
        onConfirm={() => perform(() => act('approve', { session: allow.session, workspace: allow.workspace, answer: 'yes', confirm: true }), reload)} onClose={() => setAllow(null)} /> : null}
      {removing ? <Confirm title="Delete this session?" body={`OneCrew OS forgets "${removing.title || 'this session'}" and what it kept of the conversation, here and on your company server. ${removing.provider} keeps its own record of it.`} button="Delete" destructive
        onConfirm={() => perform(() => act('session-delete', { id: removing.id, confirm: true }), reload)} onClose={() => setRemoving(undefined)} /> : null}
      {filesOf ? <ChangedFiles session={filesOf} onClose={() => setFiles('')} /> : null}
    </>
  );
}
