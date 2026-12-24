// The Inbox: what the role assistants found, as a list beside the open item, with the answers a person can give.
import { useEffect, useMemo, useState } from 'react';
import { Check, CheckCheck, CornerUpLeft, FileText, Inbox as InboxIcon, ThumbsDown } from 'lucide-react';
import { act, useApi, when } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect, Textarea } from '../components/ui/input.tsx';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/misc.tsx';
import { PostById } from './PostDetail.tsx';
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, perform } from '../components/app.tsx';

export interface InboxItem {
  id: string; title: string; severity: string; kind: string; role: string; to?: string; by?: string; status: string; updatedAt: number;
  /** The company post it asks about, which is answered with its own preview. */
  post?: string;
  text?: string[]; finding?: { detail?: string; evidence: { source: string; ref: string }[] }; wouldWrite: string[]; result?: string; owners?: string[];
}
interface HubItem { title: string; severity: string; kind: string; role: string; workspace: string; status: string }
interface InboxData { items: InboxItem[]; hub?: { from: string; items: HubItem[] }; note?: string }

const ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const KIND: Record<string, string> = { review: 'Needs your approval', question: 'Question', notify: 'For your information' };
const answerable = (it: InboxItem) => it.status === 'open' || it.status === 'failed';
const roleName = (r: string) => r.split('-').map((w) => (['ceo', 'cto', 'cfo', 'cpo', 'qa', 'hr'].includes(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1))).join(' ');

type Answer = 'approve' | 'reject' | 'return';

function AnswerDialog({ item, answer, onClose, onDone }: { item: InboxItem; answer: Answer; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [by, setBy] = useState('');
  const [authority, setAuthority] = useState(item.owners?.[0] ?? '');
  const [busy, setBusy] = useState(false);
  const limit = answer === 'return' ? 200 : 500;
  const copy = {
    approve: { title: 'Approve and write?', button: 'Approve and write', note: item.wouldWrite[0] ?? 'What it proposes is written once.' },
    reject: { title: 'Reject this finding?', button: 'Reject', note: `${roleName(item.role)} learns from your reason, so the same finding is less likely to come back.` },
    return: { title: `Send it back to ${roleName(item.role)}?`, button: 'Send back', note: 'Say what to change. The assistant runs again with your note.' },
  }[answer];
  const submit = async () => {
    setBusy(true);
    const who = item.owners ? { by, authority } : {};
    const body = answer === 'approve' ? { id: item.id, confirm: true, ...who } : { id: item.id, reason: text, ...who };
    if (await perform(() => act(`inbox-${answer}`, body), onDone)) onClose();
    setBusy(false);
  };
  const blocked = busy || (answer !== 'approve' && !text.trim()) || (item.owners ? !by.trim() : false);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>{copy.note}</DialogDescription></DialogHeader>
        {answer !== 'approve' ? (
          <Field label={answer === 'reject' ? 'Why reject it' : 'What to change'} hint={`${text.length} of ${limit} characters`} htmlFor="answer-text">
            <Textarea id="answer-text" autoFocus maxLength={limit} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        ) : null}
        {item.owners ? <div className="grid gap-4 sm:grid-cols-2">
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
  if (item.post) return <PostById id={item.post} onChanged={onChanged} />;
  return (
    <Card className="flex flex-col" aria-labelledby="item-title">
      <div className="flex flex-col gap-3 border-b p-6">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant={toneOf(item.severity)} className="capitalize">{item.severity}</Badge>
          <span>{KIND[item.kind] ?? item.kind}</span>
          {item.status !== 'open' ? <Badge variant={toneOf(item.status)}>{item.status}</Badge> : null}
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
          {item.status === 'open' && item.kind !== 'review' ? <Button onClick={() => void perform(() => act('inbox-done', { id: item.id }), onChanged)}><CheckCheck />Mark as read</Button> : null}
          <Button variant="outline" onClick={() => setAnswer('return')}><CornerUpLeft />Send back</Button>
          <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setAnswer('reject')}><ThumbsDown />Reject</Button>
        </div>
      ) : null}
      {answer ? <AnswerDialog item={item} answer={answer} onClose={() => setAnswer(null)} onDone={onChanged} /> : null}
    </Card>
  );
}

export function InboxPage() {
  const { query } = useLocation();
  const whose = query.get('role') ?? '';
  const all = query.get('show') === 'all';
  const roles = useApi<{ roles: { name: string; title: string }[] }>('roles');
  const params = new URLSearchParams();
  if (whose) params.set('role', whose);
  if (all) params.set('all', '1');
  const inbox = useApi<InboxData>('inbox' + (params.size ? '?' + params : ''));
  const items = useMemo(() => [...(inbox.data?.items ?? [])].sort((a, b) => (ORDER[a.severity] ?? 9) - (ORDER[b.severity] ?? 9) || b.updatedAt - a.updatedAt), [inbox.data]);
  const [selected, setSelected] = useState<string | null>(null);
  const current = items.find((i) => i.id === selected) ?? items[0];
  useEffect(() => { if (selected && !items.some((i) => i.id === selected)) setSelected(null); }, [items, selected]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'j' && e.key !== 'k') return;
    e.preventDefault();
    const at = items.findIndex((i) => i.id === current?.id);
    const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)))];
    if (next) { setSelected(next.id); document.getElementById('row-' + next.id)?.focus(); }
  };

  return (
    <>
      <PageHeader title="Inbox" description="What your assistants found that needs you, most urgent first." actions={
        <Tabs value={all ? 'all' : 'open'} onValueChange={(v) => setQuery('show', v === 'all' ? 'all' : '')}>
          <TabsList><TabsTrigger value="open">Open</TabsTrigger><TabsTrigger value="all">All</TabsTrigger></TabsList>
        </Tabs>} />
      {inbox.data?.note ? <p className="mb-4 text-sm text-muted-foreground">{inbox.data.note}</p> : null}
      {inbox.error ? <ErrorState message={inbox.error} onRetry={inbox.reload} /> : !inbox.data ? <LoadingState /> : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(320px,400px)_1fr]">
          <Card className="overflow-hidden">
            <div className="flex items-center gap-2 border-b p-3">
              <NativeSelect aria-label="Whose inbox" value={whose} onChange={(e) => setQuery('role', e.target.value)} className="h-8">
                <option value="">Your inbox</option>
                {(roles.data?.roles ?? []).map((r) => <option key={r.name} value={r.name}>Notes to the {r.title}</option>)}
              </NativeSelect>
              <span className="whitespace-nowrap text-xs text-muted-foreground">{items.length} {items.length === 1 ? 'item' : 'items'}</span>
            </div>
            {items.length ? (
              <ul onKeyDown={move} className="divide-y" aria-label="Items">
                {items.map((it) => {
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
            ) : <EmptyState icon={InboxIcon} title={whose ? 'No notes wait for this assistant' : 'Nothing needs you right now'}>Assistants you turn on report here.</EmptyState>}
          </Card>
          {current ? <Detail key={current.id} item={current} onChanged={inbox.reload} />
            : <Card><EmptyState icon={CheckCheck} title="You're all caught up">When an assistant finds something, it appears here with what it would do.</EmptyState></Card>}
        </div>
      )}
      {inbox.data?.hub?.items.length ? (
        <Card className="mt-6 overflow-hidden">
          <div className="flex items-center gap-2 border-b px-4 py-3"><h2 className="font-medium">Other workspaces in this scope</h2><span className="text-xs text-muted-foreground">from {inbox.data.hub.from}</span></div>
          <ul className="divide-y">{inbox.data.hub.items.map((it, i) => <li key={i} className="flex items-center gap-3 px-4 py-2.5 text-sm"><Badge variant={toneOf(it.severity)}>{it.severity}</Badge>{it.title}<span className="ml-auto text-xs text-muted-foreground">{it.workspace} · {roleName(it.role)}</span></li>)}</ul>
        </Card>
      ) : null}
    </>
  );
}
