// The Inbox: what the role assistants found, as a list beside the open item, with the answers a person can give.
import { useEffect, useMemo, useState } from 'react';
import { Check, CheckCheck, CornerUpLeft, EyeOff, FileText, Inbox as InboxIcon, ThumbsDown } from 'lucide-react';
import { act, can, onHost, useApi, when } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { Link } from '../components/Link.tsx';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect, Textarea } from '../components/ui/input.tsx';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/misc.tsx';
import { ListBar, Listed, Pager, useList } from '../components/list.tsx';
import { PostById } from './PostDetail.tsx';
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, perform } from '../components/app.tsx';

export interface InboxItem {
  id: string; title: string; severity: string; kind: string; role: string; to?: string; by?: string; status: string; updatedAt: number;
  /** The company post it asks about, which is answered with its own preview. */
  post?: string;
  text?: string[]; finding?: { detail?: string; evidence: { source: string; ref: string }[] }; issue?: { type?: string; title: string }; wouldWrite: string[]; result?: string; reason?: string; owners?: string[];
}
interface HubItem { title: string; severity: string; kind: string; role: string; workspace: string; status: string }
interface InboxData { items: InboxItem[]; hub?: { from: string; items: HubItem[] }; note?: string }

const ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const KIND: Record<string, string> = { review: 'Needs your approval', question: 'Question', notify: 'For your information' };
/** What became of an item, as the person said it. */
const STATUS: Record<string, string> = { read: 'Acknowledged', done: 'Approved', rejected: 'Rejected', failed: 'Not written' };
const statusOf = (it: InboxItem) => (it.status === 'rejected' && it.reason?.startsWith('ignored') ? 'Ignored' : it.status === 'read' && it.reason?.startsWith('sent back') ? 'Sent back' : STATUS[it.status] ?? it.status);
const answerable = (it: InboxItem) => it.status === 'open' || it.status === 'failed';
const roleName = (r: string) => r.split('-').map((w) => (['ceo', 'cto', 'cfo', 'cpo', 'qa', 'hr'].includes(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1))).join(' ');

type Answer = 'approve' | 'reject' | 'return' | 'done' | 'ignore';

const KINDS = [['', 'Not set'], ['bug', 'Bug'], ['improvement', 'Improvement'], ['gap', 'Something missing'], ['feature', 'Feature'], ['task', 'Task']] as const;
/** What a person may change in a proposed issue. The kind becomes the type or label the repository already uses for it. */
export function IssueFields({ kind, setKind, title, setTitle }: { kind: string; setKind: (v: string) => void; title: string; setTitle: (v: string) => void }) {
  return (
    <div className="grid gap-4">
      <Field label="Kind" hint="Filed with the issue type or label your repository has for it" htmlFor="issue-kind"><NativeSelect id="issue-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect></Field>
      <Field label="Title" htmlFor="issue-title"><Input id="issue-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
    </div>
  );
}

function AnswerDialog({ item, answer, onClose, onDone }: { item: InboxItem; answer: Answer; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [by, setBy] = useState('');
  const [authority, setAuthority] = useState(item.owners?.[0] ?? '');
  const [kind, setKind] = useState(item.issue?.type ?? ''), [title, setTitle] = useState(item.issue?.title ?? '');
  const [busy, setBusy] = useState(false);
  const files = answer === 'approve' ? item.issue : undefined;
  const asks = Boolean(item.owners) && !onHost;
  const says = answer === 'reject' || answer === 'return';
  const limit = answer === 'return' ? 200 : 500;
  const copy = {
    approve: { title: item.issue ? 'Create this issue?' : 'Approve and write?', button: item.issue ? 'Create the issue' : 'Approve and write', note: item.wouldWrite[0] ?? 'What it proposes is written once.' },
    reject: { title: 'Reject this finding?', button: 'Reject', note: `${roleName(item.role)} learns from your reason, so the same finding is less likely to come back.` },
    return: { title: `Send it back to ${roleName(item.role)}?`, button: 'Send back', note: 'Say what to change. The assistant runs again with your note.' },
    done: { title: 'Acknowledge it?', button: 'Acknowledge', note: 'It moves to Acknowledged. Nothing is written.' },
    ignore: { title: 'Ignore it?', button: 'Ignore', note: 'It leaves your Inbox and comes back only if it gets worse.' },
  }[answer];
  const submit = async () => {
    setBusy(true);
    // A company server knows who is answering from their sign-in.
    const who = asks ? { by, authority } : {};
    const body = answer === 'approve' ? { id: item.id, confirm: true, ...(files ? { ...(kind ? { issueType: kind } : {}), issueTitle: title } : {}), ...who } : says ? { id: item.id, reason: text, ...who } : { id: item.id, ...who };
    if (await perform(() => act(`inbox-${answer}`, body), onDone)) onClose();
    setBusy(false);
  };
  const blocked = busy || (says && !text.trim()) || (asks ? !by.trim() : false) || Boolean(files && !title.trim());
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>{copy.note}</DialogDescription></DialogHeader>
        {files ? <IssueFields kind={kind} setKind={setKind} title={title} setTitle={setTitle} /> : null}
        {says ? (
          <Field label={answer === 'reject' ? 'Why reject it' : 'What to change'} hint={`${text.length} of ${limit} characters`} htmlFor="answer-text">
            <Textarea id="answer-text" autoFocus maxLength={limit} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        ) : null}
        {asks && item.owners ? <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your employee id" htmlFor="answer-by"><Input id="answer-by" value={by} onChange={(e) => setBy(e.target.value)} autoComplete="off" /></Field>
          <Field label="Answering as" htmlFor="answer-as"><NativeSelect id="answer-as" value={authority} onChange={(e) => setAuthority(e.target.value)}>{item.owners.map((o) => <option key={o}>{o}</option>)}</NativeSelect></Field>
        </div> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant={answer === 'reject' ? 'destructive' : 'default'} disabled={blocked} onClick={submit}>{copy.button}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Detail({ item, onChanged }: { item: InboxItem; onChanged: () => void }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  // Seen or dropped in one click; the window opens only where the person has to say who they are.
  const asks = Boolean(item.owners) && !onHost;
  const quick = (a: 'done' | 'ignore') => { if (asks) setAnswer(a); else void perform(() => act(`inbox-${a}`, { id: item.id }), onChanged); };
  if (item.post) return <PostById id={item.post} onChanged={onChanged} />;
  return (
    <Card className="flex flex-col" aria-labelledby="item-title">
      <div className="flex flex-col gap-3 border-b p-6">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant={toneOf(item.severity)} className="capitalize">{item.severity}</Badge>
          <span>{KIND[item.kind] ?? item.kind}</span>
          {item.status !== 'open' ? <Badge variant={toneOf(item.status)}>{statusOf(item)}</Badge> : null}
          <span className="ml-auto">{when(item.updatedAt)}</span>
        </div>
        <h2 id="item-title" className="text-xl font-semibold leading-snug tracking-tight">{item.title}</h2>
        <p className="text-sm text-muted-foreground">From the {roleName(item.role)} assistant{item.to ? ` to ${roleName(item.to)}` : ''}{item.by ? ` · answered by ${item.by}` : ''}</p>
      </div>
      <div className="grid gap-5 p-6">
        {(item.text ?? []).map((l, i) => <p key={i} className="leading-relaxed">{l}</p>)}
        {item.finding?.detail ? <p className="leading-relaxed">{item.finding.detail}</p> : null}
        {item.finding?.evidence.length ? (
          <Section title="Evidence">
            <ul className="grid gap-2">{item.finding.evidence.map((e, i) => (
              <li key={i} className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm"><FileText className="size-4 text-muted-foreground" aria-hidden /><span className="text-muted-foreground">{e.source}</span><code className="font-mono text-xs">{e.ref}</code></li>
            ))}</ul>
          </Section>
        ) : null}
        {item.wouldWrite.length ? <Section title="What approving writes"><pre className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-mono text-xs">{item.wouldWrite.join('\n')}</pre></Section> : null}
        {item.result ? <p className="text-sm text-muted-foreground">{item.result}</p> : null}
      </div>
      {answerable(item) ? (
        <div className="mt-auto flex flex-wrap gap-2 border-t bg-muted/30 px-6 py-4">
          {item.kind === 'review' ? <Button onClick={() => setAnswer('approve')}><Check />Approve and write</Button> : null}
          <Button variant={item.kind === 'review' ? 'outline' : 'default'} title="Seen. Nothing is written" onClick={() => quick('done')}><CheckCheck />Acknowledge</Button>
          <Button variant="outline" title="Drop it. It comes back only if it gets worse" onClick={() => quick('ignore')}><EyeOff />Ignore</Button>
          <Button variant="outline" onClick={() => setAnswer('return')}><CornerUpLeft />Send back</Button>
          <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setAnswer('reject')}><ThumbsDown />Reject</Button>
        </div>
      ) : null}
      {answer ? <AnswerDialog item={item} answer={answer} onClose={() => setAnswer(null)} onDone={onChanged} /> : null}
    </Card>
  );
}

/** On a company server the Inbox is also where decisions that wait for an answer are seen first. */
function DecisionsWaiting() {
  const data = useApi<{ decisions: { id: string; title: string; state: string; proposedBy: string; blocked?: string }[] }>(onHost ? 'decisions' : null);
  const waiting = (data.data?.decisions ?? []).filter((d) => !d.blocked && (d.state === 'proposed' || d.state === 'stale'));
  if (!waiting.length) return null;
  return (
    <Card className="mb-6 overflow-hidden">
      <div className="border-b px-5 py-3 font-medium">Decisions waiting for an answer</div>
      <ul className="divide-y">{waiting.map((d) => <li key={d.id}><Link to="/decisions" className="flex flex-wrap items-center gap-x-3 px-5 py-3 hover:bg-muted/50"><span className="font-medium">{d.title}</span><span className="text-xs text-muted-foreground">{d.id} · proposed by {d.proposedBy}</span></Link></li>)}</ul>
    </Card>
  );
}

export function InboxPage() {
  const { query } = useLocation();
  const whose = query.get('role') ?? '';
  const show = query.get('show') ?? '';
  const all = show === 'all' || show === 'acknowledged';
  const roles = useApi<{ roles: { name: string; title: string }[] }>(can('role') ? 'roles' : null);
  const params = new URLSearchParams();
  if (whose) params.set('role', whose);
  if (all) params.set('all', '1');
  const inbox = useApi<InboxData>('inbox' + (params.size ? '?' + params : ''));
  const items = useMemo(() => (inbox.data?.items ?? []).filter((i) => show !== 'acknowledged' || i.status === 'read').sort((a, b) => (ORDER[a.severity] ?? 9) - (ORDER[b.severity] ?? 9) || b.updatedAt - a.updatedAt), [inbox.data, show]);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useList(items, (i) => `${i.id} ${i.title} ${roleName(i.role)} ${i.severity} ${KIND[i.kind] ?? ''}`);
  const current = list.shown.find((i) => i.id === selected) ?? list.shown[0];
  useEffect(() => { if (selected && !items.some((i) => i.id === selected)) setSelected(null); }, [items, selected]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'j' && e.key !== 'k') return;
    e.preventDefault();
    const at = list.shown.findIndex((i) => i.id === current?.id);
    const next = list.shown[Math.max(0, Math.min(list.shown.length - 1, at + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)))];
    if (next) { setSelected(next.id); document.getElementById('row-' + next.id)?.focus(); }
  };

  return (
    <>
      <PageHeader title="Inbox" description="What your assistants found that needs you, most urgent first." actions={
        <Tabs value={show || 'open'} onValueChange={(v) => setQuery('show', v === 'open' ? '' : v)}>
          <TabsList><TabsTrigger value="open">Open</TabsTrigger><TabsTrigger value="acknowledged">Acknowledged</TabsTrigger><TabsTrigger value="all">All</TabsTrigger></TabsList>
        </Tabs>} />
      <DecisionsWaiting />
      {inbox.data?.note ? <p className="mb-4 text-sm text-muted-foreground">{inbox.data.note}</p> : null}
      {inbox.error ? <ErrorState message={inbox.error} onRetry={inbox.reload} /> : !inbox.data ? <LoadingState /> : (
        <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(320px,400px)_1fr]">
          <Card className="overflow-hidden">
            <div className="flex items-center gap-2 border-b p-3">
              <NativeSelect aria-label="Whose inbox" value={whose} onChange={(e) => setQuery('role', e.target.value)} className="h-8">
                <option value="">Your inbox</option>
                {(roles.data?.roles ?? []).map((r) => <option key={r.name} value={r.name}>Notes to the {r.title}</option>)}
              </NativeSelect>
              <span className="whitespace-nowrap text-xs text-muted-foreground">{items.length} {items.length === 1 ? 'item' : 'items'}</span>
            </div>
            <ListBar list={list} label="the Inbox" />
            {list.shown.length ? (
              <ul onKeyDown={move} className="divide-y" aria-label="Items">
                {list.shown.map((it) => {
                  const active = it.id === current?.id;
                  return (
                    <li key={it.id}>
                      <button id={'row-' + it.id} aria-current={active} onClick={() => setSelected(it.id)}
                        className={cn('flex w-full cursor-pointer flex-col gap-1.5 border-l-2 px-4 py-3 text-left transition-colors', active ? 'border-primary bg-accent/60' : 'border-transparent hover:bg-muted/50')}>
                        <span className="flex items-start gap-2"><span className={cn('mt-1.5 size-2 shrink-0 rounded-full', it.severity === 'critical' || it.severity === 'high' ? 'bg-destructive' : it.severity === 'medium' ? 'bg-warning' : 'bg-info')} aria-hidden />
                          <span className="font-medium leading-snug">{it.title}</span></span>
                        <span className="flex items-center gap-1.5 pl-4 text-xs text-muted-foreground"><span className="capitalize">{it.severity}</span>·<span>{roleName(it.role)}</span>·<span>{when(it.updatedAt)}</span></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : items.length ? <p className="px-5 py-8 text-center text-sm text-muted-foreground">Nothing matches. Try other words.</p> : <EmptyState icon={InboxIcon} title={show === 'acknowledged' ? 'Nothing acknowledged yet' : whose ? 'No notes wait for this assistant' : 'Nothing needs you right now'}>{show === 'acknowledged' ? 'Items you acknowledge are kept here.' : 'Assistants you turn on report here.'}</EmptyState>}
            <Pager list={list} label="the Inbox" />
          </Card>
          {current ? <Detail key={current.id} item={current} onChanged={inbox.reload} />
            : <Card><EmptyState icon={CheckCheck} title="You're all caught up">When an assistant finds something, it appears here with what it would do.</EmptyState></Card>}
        </div>
      )}
      {inbox.data?.hub?.items.length ? (
        <Card className="mt-6 overflow-hidden">
          <div className="flex items-center gap-2 border-b px-4 py-3"><h2 className="font-medium">Other workspaces in this scope</h2><span className="text-xs text-muted-foreground">from {inbox.data.hub.from}</span></div>
          <Listed items={inbox.data.hub.items} text={(it) => `${it.title} ${it.workspace} ${it.role} ${it.severity}`} label="other workspaces">{(shown) => <ul className="divide-y">{shown.map((it, i) => <li key={i} className="flex items-center gap-3 px-4 py-2.5 text-sm"><Badge variant={toneOf(it.severity)}>{it.severity}</Badge>{it.title}<span className="ml-auto text-xs text-muted-foreground">{it.workspace} · {roleName(it.role)}</span></li>)}</ul>}</Listed>
        </Card>
      ) : null}
    </>
  );
}
