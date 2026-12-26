// The engineering pages: Git and GitHub, Quality, and Releases.
import { DiffSheet } from '../components/Diff.tsx';
import { useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, CircleX, ExternalLink, GitBranch, GitCommitHorizontal, GitPullRequest, MessageSquare, Rocket, ShieldCheck, Wrench, CircleDot } from 'lucide-react';
import { act, get, useApi, when } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { navigate } from '../router.ts';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, Textarea } from '../components/ui/input.tsx';
import { Table, TBody, TD, TH, THead, TR, Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/misc.tsx';
import { EmptyState, Loader, Notice, PageHeader, Section, StatCard, Stats, perform } from '../components/app.tsx';
import { FormAction, type FormField } from '../components/forms.tsx';
import { Listed } from '../components/list.tsx';
import { Confirm } from '../components/Confirm.tsx';

// Git and GitHub ----------------------------------------------------------------------------------------------------

interface GitStatus { branch?: string; upstream?: string; ahead: number; behind: number; clean: boolean; operation?: string; staged: (string | { path: string })[]; unstaged: (string | { path: string })[]; untracked: (string | { path: string })[]; conflicted: (string | { path: string })[] }
interface Commit { hash: string; date: string; author: string; subject: string }
interface Pull { number: number; title: string; url: string; isDraft: boolean; headRefName: string; checks: string; review?: string }
interface Issue { number: number; title: string; url: string }
interface GitHub { pulls?: Pull[]; issues?: Issue[]; updates?: { number: number; text: string; title: string; kind: string }[]; first?: boolean; error?: string }
const CHECKS: Record<string, [string, 'success' | 'destructive' | 'warning' | 'secondary']> = { pass: ['Checks passing', 'success'], fail: ['Checks failing', 'destructive'], pending: ['Checks running', 'warning'], none: ['No checks', 'secondary'] };
const REVIEWS: Record<string, [string, 'success' | 'destructive' | 'warning']> = { APPROVED: ['Approved', 'success'], CHANGES_REQUESTED: ['Changes asked', 'destructive'], REVIEW_REQUIRED: ['Waiting for review', 'warning'] };
const path = (f: string | { path: string }) => (typeof f === 'string' ? f : f.path);

type Write = { kind: 'pr-comment' | 'approve' | 'changes' | 'issue-comment' | 'issue-close'; number: number; title: string };

function WriteDialog({ w, onClose, onDone }: { w: Write; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const meta = {
    'pr-comment': { title: `Comment on pull request #${w.number}?`, button: 'Comment', need: true, run: () => act('pr-comment', { number: w.number, text, confirm: true }) },
    approve: { title: `Approve pull request #${w.number}?`, button: 'Approve', need: false, run: () => act('pr-review', { number: w.number, verdict: 'approve', text, confirm: true }) },
    changes: { title: `Ask for changes on #${w.number}?`, button: 'Ask for changes', need: true, run: () => act('pr-review', { number: w.number, verdict: 'changes', text, confirm: true }) },
    'issue-comment': { title: `Comment on issue #${w.number}?`, button: 'Comment', need: true, run: () => act('issue-comment', { number: w.number, text, confirm: true }) },
    'issue-close': { title: `Close issue #${w.number} as done?`, button: 'Close issue', need: false, run: () => act('issue-close', { number: w.number, confirm: true }) },
  }[w.kind];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>{meta.title}</DialogTitle><DialogDescription>{w.title}. It is posted on GitHub as you.</DialogDescription></DialogHeader>
        {w.kind !== 'issue-close' ? <Field label={meta.need ? 'Message' : 'Message (optional)'} htmlFor="gh-text"><Textarea id="gh-text" autoFocus value={text} onChange={(e) => setText(e.target.value)} /></Field> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy || (meta.need && !text.trim())} onClick={async () => { setBusy(true); if (await perform(meta.run, onDone)) onClose(); setBusy(false); }}>{meta.button}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function GitPage() {
  const git = useApi<{ status: GitStatus; log: Commit[] }>('git');
  const [message, setMessage] = useState('');
  const [all, setAll] = useState(true);
  const [push, setPush] = useState(false);
  const [shown, setShown] = useState<{ title: string; from: string } | null>(null);
  return (
    <>
      <PageHeader icon={GitBranch} title="Changes" description="Your branch, what changed and what was committed. Commits and pushes run the same checks as the terminal." />
      <Loader loaded={git}>{({ status: s, log }) => {
        const changed = [...s.staged, ...s.unstaged, ...s.untracked, ...s.conflicted];
        return <>
          <Card className="mb-6"><CardContent className="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
            <div className="flex items-center gap-2"><GitBranch className="size-5 text-primary" aria-hidden /><span className="font-mono font-semibold">{s.branch || 'detached'}</span></div>
            <span className="text-sm text-muted-foreground">{s.upstream ? `tracks ${s.upstream}` : 'not pushed yet'}</span>
            {s.upstream ? <Badge variant={s.behind ? 'warning' : 'secondary'}>{s.ahead} ahead · {s.behind} behind</Badge> : null}
            <Badge variant={s.clean ? 'success' : 'warning'}>{s.clean ? 'Clean' : `${changed.length} changed`}</Badge>
            {s.operation ? <Badge variant="destructive">{s.operation} in progress</Badge> : null}
            <div className="ml-auto flex flex-wrap gap-2"><FormAction action="git-branch" label="New branch" size="sm" icon={GitBranch} title="Start a branch" submit="Start it" onDone={git.reload} description="It starts from the base branch, and the changes you have not committed come along." fields={[{ name: 'name', label: 'Name', required: true, placeholder: 'fix/checkout-total', hint: 'Letters, digits, and . _ - /' }]} /><Button variant="outline" size="sm" onClick={() => void perform(() => act('git-pull', {}), git.reload)}><ArrowDownToLine />Pull</Button><Button variant="outline" size="sm" onClick={() => setPush(true)}><ArrowUpFromLine />Push</Button></div>
          </CardContent></Card>
          <div className="mb-6 grid items-start gap-6 @3xl:grid-cols-[1fr_380px]">
            <Card><CardHeader><CardTitle>Changes</CardTitle><CardDescription>{changed.length ? 'Press a file to see what changed in it.' : 'Nothing to commit.'}</CardDescription></CardHeader>
              <CardContent className="pt-3">{changed.length ? <Listed items={([['Staged', s.staged, 'success'], ['Changed', s.unstaged, 'warning'], ['New', s.untracked, 'info'], ['Conflict', s.conflicted, 'destructive']] as const).flatMap(([label, list, tone]) => list.map((f) => ({ label, tone, path: path(f) })))} text={(f) => `${f.label} ${f.path}`} label="changed files" size={12} loose>{(shown) => <ul className="divide-y rounded-lg border text-sm">{shown.map((f) =>
                <li key={f.label + f.path} className="flex items-center gap-3 px-3 py-2"><Badge variant={f.tone}>{f.label}</Badge><button type="button" className="min-w-0 flex-1 cursor-pointer truncate text-left font-mono text-xs hover:underline" title={`What changed in ${f.path}`} onClick={() => setShown({ title: f.path, from: `git?file=${encodeURIComponent(f.path)}` })}>{f.path}</button>{f.label === 'Conflict' ? null : <Button size="sm" variant="ghost" aria-label={`${f.label === 'Staged' ? 'Leave out' : 'Include'} ${f.path}`} onClick={() => void perform(() => act(f.label === 'Staged' ? 'git-unstage' : 'git-stage', { files: [f.path] }), git.reload)}>{f.label === 'Staged' ? 'Leave out' : 'Include'}</Button>}</li>)}</ul>}</Listed>
                : <p className="text-sm text-muted-foreground">The working tree matches the last commit.</p>}</CardContent></Card>
            <Card><CardHeader><CardTitle>Commit</CardTitle><CardDescription>Say what the change does, then why.</CardDescription></CardHeader>
              <CardContent className="grid gap-3 pt-3"><Textarea aria-label="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Fix the checkout total when a coupon is removed" />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-[var(--primary)]" />Take every changed file. A new file goes in once you press Include on it</label>
                <Button disabled={!message.trim() || !changed.length} onClick={() => void perform(() => act('git-commit', { message, all }), () => { setMessage(''); git.reload(); })}><GitCommitHorizontal />Commit</Button></CardContent></Card>
          </div>
          <h2 className="mb-3 font-semibold">History</h2>
          {log.length ? <Card className="overflow-hidden"><Listed items={log} text={(c) => `${c.hash} ${c.subject} ${c.author} ${c.date}`} label="commits">{(shown) => <Table><THead><TR className="hover:bg-transparent"><TH>Commit</TH><TH>Message</TH><TH>Author</TH><TH>Date</TH></TR></THead>
              <TBody>{shown.map((c) => <TR key={c.hash}><TD><button type="button" className="cursor-pointer font-mono text-xs text-primary hover:underline" aria-label={`What ${c.hash} changed`} onClick={() => setShown({ title: c.subject, from: `git?commit=${c.hash}` })}>{c.hash}</button></TD><TD className="font-medium">{c.subject}</TD><TD className="text-muted-foreground">{c.author}</TD><TD className="whitespace-nowrap text-muted-foreground">{c.date}</TD></TR>)}</TBody></Table>}</Listed></Card>
              : <Card><EmptyState icon={GitCommitHorizontal} title="No commits yet">Your first commit shows here.</EmptyState></Card>}
          {shown ? <DiffSheet {...shown} onClose={() => setShown(null)} /> : null}
          {push ? <Confirm title={`Push ${s.branch} to the remote?`} body="The pull-request checks run first; nothing is pushed if they fail." button="Push" onConfirm={() => perform(() => act('git-push', { confirm: true }), git.reload)} onClose={() => setPush(false)} /> : null}
        </>;
      }}</Loader>
    </>
  );
}

export function PullsPage() {
  const gh = useApi<GitHub>('github');
  const [write, setWrite] = useState<Write | null>(null);
  return (
    <>
      <PageHeader icon={GitPullRequest} title="Pull requests" description="Your pull requests with their checks and reviews, and the issues assigned to you." />
          <Tabs defaultValue="pulls">
            <TabsList><TabsTrigger value="pulls"><GitPullRequest />Pull requests</TabsTrigger><TabsTrigger value="issues"><CircleDot />Issues</TabsTrigger></TabsList>
            <TabsContent value="pulls" className="mt-4"><Loader loaded={gh}>{(g) => !g.pulls ? <Notice tone="info">Pull requests are not shown: {g.error || 'they need the gh program, signed in to GitHub'}.</Notice> : <>
              {g.updates?.length ? <Card className="mb-4 border-info/30 bg-info/5"><CardHeader><CardTitle>{g.first ? 'Where your pull requests stand' : 'New since you last looked'}</CardTitle></CardHeader><CardContent className="grid gap-1 pt-2 text-sm">{g.updates.map((u, i) => <p key={i} className={cn(u.kind === 'check-failed' && 'text-destructive')}>#{u.number} {u.text}: {u.title}</p>)}</CardContent><CardFooter><Button size="sm" variant="outline" onClick={() => void perform(() => act('pr-updates-seen', {}), gh.reload)}>Mark as seen</Button></CardFooter></Card> : null}
              {g.pulls.length ? <Card className="overflow-hidden"><Listed items={g.pulls} text={(p) => `#${p.number} ${p.title} ${p.headRefName}`} label="pull requests" filter={{ label: 'Checks', of: (p) => p.checks, name: (c) => CHECKS[c]?.[0] ?? c }}>{(shown) => <ul className="divide-y">{shown.map((p) => (
                <li key={p.number} className="flex flex-wrap items-center gap-3 px-5 py-4"><GitPullRequest className={cn('size-5', p.isDraft ? 'text-muted-foreground' : 'text-success')} aria-hidden />
                  <div className="min-w-0 flex-1"><a href={p.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{p.title} <ExternalLink className="inline size-3 text-muted-foreground" aria-hidden /></a><p className="text-xs text-muted-foreground">#{p.number} · {p.headRefName}{p.isDraft ? ' · draft' : ''}</p></div>
                  <Badge variant={CHECKS[p.checks]?.[1] ?? 'secondary'}>{CHECKS[p.checks]?.[0] ?? p.checks}</Badge>{p.review && REVIEWS[p.review] ? <Badge variant={REVIEWS[p.review]![1]}>{REVIEWS[p.review]![0]}</Badge> : null}
                  <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setWrite({ kind: 'pr-comment', number: p.number, title: p.title })}><MessageSquare />Comment</Button><Button size="sm" variant="ghost" onClick={() => setWrite({ kind: 'approve', number: p.number, title: p.title })}><CheckCircle2 />Approve</Button><Button size="sm" variant="ghost" onClick={() => setWrite({ kind: 'changes', number: p.number, title: p.title })}>Ask for changes</Button></div>
                </li>))}</ul>}</Listed></Card> : <Card><EmptyState icon={GitPullRequest} title="No open pull requests">Pull requests you open from this repository show here with their checks and reviews.</EmptyState></Card>}
            </>}</Loader></TabsContent>
            <TabsContent value="issues" className="mt-4"><Loader loaded={gh}>{(g) => g.issues?.length ? <Card className="overflow-hidden"><Listed items={g.issues} text={(i) => `#${i.number} ${i.title}`} label="issues">{(shown) => <ul className="divide-y">{shown.map((i) => (
              <li key={i.number} className="flex flex-wrap items-center gap-3 px-5 py-4"><CircleDot className="size-5 text-success" aria-hidden /><div className="min-w-0 flex-1"><a href={i.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{i.title}</a><p className="text-xs text-muted-foreground">#{i.number} · assigned to you</p></div>
                <Button size="sm" variant="ghost" onClick={() => setWrite({ kind: 'issue-comment', number: i.number, title: i.title })}><MessageSquare />Comment</Button><Button size="sm" variant="ghost" onClick={() => setWrite({ kind: 'issue-close', number: i.number, title: i.title })}><CircleX />Close</Button></li>))}</ul>}</Listed></Card>
              : <Card><EmptyState icon={CircleDot} title="No issues assigned to you">{g.issues ? 'Issues assigned to you on GitHub show here.' : g.error || 'Issues need the gh program, signed in to GitHub.'}</EmptyState></Card>}</Loader></TabsContent>
          </Tabs>
      {write ? <WriteDialog w={write} onClose={() => setWrite(null)} onDone={gh.reload} /> : null}
    </>
  );
}

// Quality -----------------------------------------------------------------------------------------------------------

interface Check { id: string; status: string; category: string; reason?: string }
interface Quality { installed: boolean; verification: { state: string; stale?: boolean; latest?: { counts: { pass: number; fail: number; skip: number; blocked: number; total: number }; tier: string; at: string; checks: Check[]; failedOutput: string[] } }; standards: { installed: boolean; preset?: string; rows: Record<string, unknown>[] } }
interface Governance { installed: boolean; problems: { file: string; line: number; rule: string; message: string; fixable: boolean }[]; rules: { id: string; why?: string }[]; files: { path: string; kind: string; lines: number }[] }

export function QualityPage() {
  const q = useApi<Quality>('quality');
  const gov = useApi<Governance>('governance');
  const [audit, setAudit] = useState<{ rows: { level: string; label: string; detail?: string; fix?: string }[] } | 'running' | string | null>(null);
  const [running, setRunning] = useState(false);
  const [fix, setFix] = useState(false);
  const [probe, setProbe] = useState('');
  const [protects, setProtects] = useState<{ id: string; why: string; instead: string }[] | null>(null);
  return (
    <>
      <PageHeader icon={ShieldCheck} title="Checks" description="The repository's checks, its audit, and the rules agents follow." actions={q.data?.installed ? <Button disabled={running} onClick={async () => { setRunning(true); await perform(() => act('quality-record', {}), q.reload); setRunning(false); }}><CheckCircle2 />{running ? 'Running the checks…' : 'Run the fast checks'}</Button> : null} />
      <Loader loaded={q}>{({ installed, verification: v }) => {
        const l = v.latest;
        return <>
          {v.stale ? <div className="mb-4"><Notice>The files changed after this run, so run the checks again before trusting it.</Notice></div> : null}
          {l ? <>
            <Stats><StatCard label="Passed" value={l.counts.pass} tone="success" /><StatCard label="Failed" value={l.counts.fail} tone={l.counts.fail ? 'destructive' : undefined} /><StatCard label="Skipped" value={l.counts.skip} hint="Skipped checks did not run" /><StatCard label="Last run" value={when(l.at)} hint={`${l.tier} tier, ${l.counts.total} checks`} /></Stats>
            {l.checks.some((c) => c.status !== 'pass') ? <Card className="mb-6 overflow-hidden"><Listed items={l.checks.filter((c) => c.status !== 'pass')} text={(c) => `${c.id} ${c.category} ${c.status} ${c.reason ?? ''}`} label="checks" filter={{ label: 'Result', of: (c) => c.status }}>{(shown) => <Table><THead><TR className="hover:bg-transparent"><TH>Check</TH><TH>Area</TH><TH>Result</TH><TH>Why</TH></TR></THead>
              <TBody>{shown.map((c) => <TR key={c.id}><TD className="font-mono text-xs">{c.id}</TD><TD>{c.category}</TD><TD><Badge variant={c.status === 'fail' ? 'destructive' : 'secondary'} className="capitalize">{c.status}</Badge></TD><TD className="text-muted-foreground">{c.reason ?? ''}</TD></TR>)}</TBody></Table>}</Listed></Card> : null}
            {l.failedOutput.length ? <details className="mb-6 rounded-xl border bg-card p-4"><summary className="cursor-pointer font-medium">What the failed checks printed</summary><pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-[#0b0f14] p-3 font-mono text-xs text-[#d6dde6]">{l.failedOutput.join('\n\n')}</pre></details> : null}
          </> : <Card className="mb-6">{installed ? <EmptyState icon={ShieldCheck} title="No checks have run yet">Run the fast checks to record where the repository stands.</EmptyState>
            : <EmptyState icon={ShieldCheck} title="This repository has no checks yet" action={<Button onClick={() => navigate('/setup')}>Set up checks</Button>}>Setup adds checks for secrets, conflicts and your own tests, and the rules your coding agents follow.</EmptyState>}</Card>}
          {installed ? <p className="mb-6 text-xs text-muted-foreground">Passing checks say only that those checks passed, not that every feature works.</p> : null}
        </>;
      }}</Loader>
      <div className="grid items-start gap-6 @3xl:grid-cols-2">
        <Card><CardHeader><CardTitle>Audit</CardTitle><CardDescription>Security, dependencies, secrets and repository hygiene. It takes a minute or more.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 pt-3">
            {audit && typeof audit === 'object' ? <Listed items={audit.rows} text={(x) => `${x.level} ${x.label} ${x.detail ?? ''} ${x.fix ?? ''}`} label="audit results" filter={{ label: 'Result', of: (x) => x.level }} loose>{(shown) => <ul className="divide-y rounded-lg border text-sm">{shown.map((x, i) => <li key={i} className="flex items-start gap-3 px-3 py-2"><Badge variant={x.level === 'fail' ? 'destructive' : x.level === 'warn' ? 'warning' : 'success'} className="capitalize">{x.level}</Badge><div><p>{x.label}{x.detail ? <span className="text-muted-foreground"> ({x.detail})</span> : null}</p>{x.fix ? <p className="text-xs text-muted-foreground">Fix: {x.fix}</p> : null}</div></li>)}</ul>}</Listed>
              : typeof audit === 'string' && audit !== 'running' ? <Notice>{audit}</Notice> : null}
            <Button variant="outline" className="w-fit" disabled={audit === 'running'} onClick={async () => { setAudit('running'); try { setAudit(await get('audit')); } catch (e) { setAudit('Not read: ' + (e as Error).message); } }}>{audit === 'running' ? 'Running the audit…' : 'Run the audit'}</Button>
          </CardContent></Card>
        {gov.data?.installed ? <Card><CardHeader><CardTitle>Agent rules</CardTitle><CardDescription>{gov.data.rules.length} rules across {gov.data.files.length} instruction files.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 pt-3">
            {gov.data.problems.length ? <Listed items={gov.data.problems} text={(p) => `${p.file} ${p.rule} ${p.message}`} label="problems" size={8} loose>{(shown) => <ul className="grid gap-2">{shown.map((p, i) => <li key={i}><Notice>{p.file}:{p.line} {p.rule}: {p.message}</Notice></li>)}</ul>}</Listed> : <p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="size-4" />The rules and instruction files have no problems.</p>}
            <Section title="Which rules protect a file"><div className="flex gap-2"><Input value={probe} onChange={(e) => setProbe(e.target.value)} placeholder="src/index.ts" aria-label="File path" /><Button variant="outline" disabled={!probe.trim()} onClick={async () => { try { setProtects((await get<{ protects: { id: string; why: string; instead: string }[] }>('governance?path=' + encodeURIComponent(probe.trim()))).protects); } catch { setProtects([]); } }}>Check</Button></div>
              {protects ? (protects.length ? <ul className="grid gap-1 text-sm">{protects.map((x) => <li key={x.id}><b>{x.id}</b>: {x.why} Instead: {x.instead}</li>)}</ul> : <p className="text-sm text-muted-foreground">No rule protects that file.</p>) : null}</Section>
            {gov.data.problems.some((p) => p.fixable) ? <Button variant="outline" className="w-fit" onClick={() => setFix(true)}><Wrench />Fix the rules files</Button> : null}
          </CardContent></Card> : null}
      </div>
      {fix ? <Confirm title="Write the fix to the rules files?" body="It changes the rules agents follow in this repository." button="Write the fix" onConfirm={() => perform(() => act('governance-apply', { op: 'fix', confirm: true }), gov.reload)} onClose={() => setFix(false)} /> : null}
    </>
  );
}

// Releases ----------------------------------------------------------------------------------------------------------

interface Releases { repository: boolean; suggestion: { version: string; commits: string[]; since?: string; why: string; notes: string[] }; scheme: { inUse: string; recommended: { scheme: string; why: string } }; guide: string; open: { version: string; kind: string; branch?: string; standing: { tested: boolean; approved: boolean; published: boolean }; last?: { what: string; at: string }; active: boolean; asks: { name: string; target?: string; words: 'required' | 'optional' | 'none'; mayFail: boolean; runs?: string }; next: { command: string; why: string } }[] }

const STEPS: Record<string, { label: string; does: string }> = {
  cut: { label: 'Cut the release', does: 'Creates the release branch and switches this workspace to it. From then on only fixes go in.' },
  candidate: { label: 'Make a candidate', does: 'Sets the version, writes the changelog and commits both. That commit is what gets tested.' },
  test: { label: 'Test it', does: 'Records the result against the candidate commit.' },
  deploy: { label: 'Deploy', does: 'Deploys the tested version and records it.' },
  smoke: { label: 'Check it works', does: 'Checks the deployed version and records the result.' },
  approve: { label: 'Approve', does: 'Your go for this version, recorded with your reason.' },
  publish: { label: 'Publish', does: 'Tags the approved commit, and pushes the tag and any release branch to origin.' },
  rollback: { label: 'Roll back', does: 'Rolls the environment back and records why.' },
  hotfix: { label: 'Start a hotfix', does: 'Creates a hotfix branch from the last released tag and switches this workspace to it.' },
  finish: { label: 'Finish the release', does: 'Closes this release.' },
};
const ASKED: Record<string, string> = { approve: 'Why it is ready', rollback: 'What failed' };

export interface NextStep { version: string; asks: { name: string; target?: string; words: 'required' | 'optional' | 'none'; mayFail: boolean; runs?: string }; next: { command: string; why: string } }
export function ReleaseStep({ x, extra, against, onDone }: { x: NextStep; /** Sent with it, such as which computer does it. */ extra?: Record<string, unknown>; /** Something stands against a go, so it needs a second yes. */ against?: boolean; onDone: () => void }) {
  const a = x.asks;
  const s = STEPS[a.name] ?? { label: a.name, does: '' };
  const label = a.target ? `${s.label}: ${a.target}` : s.label;
  const fields: FormField[] = a.words === 'none' ? [] : [{ name: 'words', label: ASKED[a.name] ?? 'What you checked', kind: 'area', required: a.words === 'required' }];
  if (a.name === 'approve' && against) fields.push({ name: 'anyway', label: 'Go anyway, with what stands against it', kind: 'check', required: true });
  if (a.mayFail) fields.push({ name: 'failed', label: 'It did not work', kind: 'check' });
  return <FormAction action="release-step" confirm extra={{ ...extra, version: x.version, command: x.next.command }} label={label} variant="default" size="sm" icon={Rocket} title={`${label}, ${x.version}?`} submit={s.label} fields={fields} onDone={onDone}
    description={<>{s.does}{a.runs ? <> It runs <code className="font-mono text-xs">{a.runs}</code>, which can take several minutes. You can leave this page.</> : null}</>} />;
}

/** What the next version would hold and how versions are numbered: the end of the Releases page. */
export function NextVersion() {
  const data = useApi<Releases>('releases');
  return <Loader loaded={data}>{(r) => {
    if (!r.repository) return null;
    const s = r.suggestion;
    return <div className="mt-6 grid items-start gap-6 @3xl:grid-cols-[1fr_380px]">
      <div className="grid gap-6">
        <Card><CardHeader><CardDescription>Next version</CardDescription><CardTitle className="font-mono text-3xl">{s.version}</CardTitle></CardHeader>
          <CardContent className="grid gap-3 pt-3 text-sm"><p>{s.commits.length} {s.commits.length === 1 ? 'commit' : 'commits'} since {s.since || 'the start'}. {s.version} because {s.why}.</p>{s.notes.map((n) => <Notice key={n}>{n}</Notice>)}
            <Listed items={s.commits} text={(c) => c} label="commits" size={12} loose>{(shown) => shown.length ? <ul className="divide-y rounded-lg border">{shown.map((c, i) => <li key={i} className="px-3 py-2 font-mono text-xs">{c}</li>)}</ul> : null}</Listed></CardContent></Card>
        {r.open.filter((x) => !x.active).map((x) => <Card key={x.version}><CardHeader><div className="flex items-center gap-3"><CardTitle className="font-mono">{x.version}</CardTitle>{x.kind === 'hotfix' ? <Badge variant="warning">Hotfix</Badge> : null}{x.branch ? <span className="font-mono text-xs text-muted-foreground">{x.branch}</span> : null}</div></CardHeader>
          <CardContent className="pt-3 text-sm text-muted-foreground">Also open. Finish the newer release first.</CardContent></Card>)}
      </div>
      <Card><CardHeader><CardTitle>Numbering</CardTitle><CardDescription>{r.scheme.inUse === r.scheme.recommended.scheme ? `${r.scheme.inUse}: ${r.scheme.recommended.why}.` : `${r.scheme.inUse} is in use. ${r.scheme.recommended.scheme} would suit this repository better: ${r.scheme.recommended.why}.`}</CardDescription></CardHeader>
        <CardContent className="pt-3"><details><summary className="cursor-pointer text-sm font-medium">How to number a release</summary><pre className="mt-3 whitespace-pre-wrap text-xs text-muted-foreground">{r.guide}</pre></details></CardContent></Card>
    </div>;
  }}</Loader>;
}
