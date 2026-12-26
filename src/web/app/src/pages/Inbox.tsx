// The Inbox: what the role assistants found, as a list beside the open item, with the answers a person can give.
import { roleName } from '../words.ts';
import { Picks } from '../components/Picks.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Check, CheckCheck, CircleCheck, CornerUpLeft, ExternalLink, FileText, Inbox as InboxIcon, Plus, ThumbsDown, type LucideIcon } from 'lucide-react';
import { act, can, onHost, useApi, when } from '../api.ts';
import { navigate, setQuery, useLocation } from '../router.ts';
import { Link } from '../components/Link.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { MakeDialog, MAKES, type Draft } from '../components/Make.tsx';
import type { MySettings } from '../components/choices.tsx';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect, Textarea } from '../components/ui/input.tsx';

import { ListBar, Listed, Pager, useList } from '../components/list.tsx';
import { PostById } from './PostDetail.tsx';
import { EmptyState, ErrorState, LoadingState, PageHeader, Section, perform } from '../components/app.tsx';

export interface InboxItem {
  id: string; title: string; severity: string; kind: string; role: string; to?: string; by?: string; status: string; updatedAt: number;
  /** The company post, or the message to somebody, it asks about; a post is answered with its own preview. */
  post?: string; message?: string;
  text?: string[]; finding?: { detail?: string; evidence: { source: string; ref: string }[] };
  /** What can be made of it, whether its assistant proposed that, and what was made of it before. */
  draft?: Draft; proposed?: boolean; again?: string;
  wouldWrite: string[]; result?: string; url?: string; reason?: string; owners?: string[];
}
interface HubItem { title: string; severity: string; kind: string; role: string; workspace: string; status: string }
interface InboxData { items: InboxItem[]; hub?: { from: string; items: HubItem[] }; note?: string }

const ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const KIND: Record<string, string> = { review: 'Needs your approval', question: 'Asks you a question', notify: 'For your information' };
/** What became of an item, as a person would say it. */
const STATUS: Record<string, string> = { read: 'Done', done: 'Approved', rejected: 'Not useful', failed: 'Did not work', approving: 'Working on it' };
const statusOf = (it: InboxItem) => (it.status === 'read' && it.reason?.startsWith('sent back') ? 'Sent back' : STATUS[it.status] ?? it.status);
const reasonOf = (it: InboxItem) => { const r = it.reason?.replace(/^(sent back|ignored): /, ''); return r && !it.reason?.startsWith('ignored') ? r : undefined; };
const answerable = (it: InboxItem) => it.status === 'open' || it.status === 'failed';

type Answer = 'approve' | 'reject' | 'return' | 'done';

function AnswerDialog({ item, answer, onClose, onDone }: { item: InboxItem; answer: Answer; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [by, setBy] = useState('');
  const [authority, setAuthority] = useState(item.owners?.[0] ?? '');
  const [now, setNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const asks = Boolean(item.owners) && !onHost, who = roleName(item.role), asked = item.kind === 'question', runs = answer === 'return' && !item.message && can('role-run');
  const copy = {
    approve: { title: item.message ? 'Send this message?' : 'Do this?', button: item.message ? 'Send it' : 'Do it', note: item.wouldWrite[0] ?? 'What it proposes is done once.', field: '', limit: 0 },
    reject: { title: 'Not useful?', button: 'Remove it', note: `It leaves your Inbox and comes back only if it gets worse.`, field: `What is wrong with it (optional). ${who} learns from it`, limit: 500 },
    return: { title: asked ? `Answer ${who}` : `Ask ${who} to change it`, button: asked ? 'Send the answer' : 'Send back', note: `${who} reads it the next time it runs, and this leaves your Inbox until then.`, field: asked ? 'Your answer' : 'What to change', limit: 200 },
    done: { title: 'Mark as done?', button: 'Mark as done', note: 'It moves to Done. Nothing is created or sent.', field: '', limit: 0 },
  }[answer];
  const submit = async () => {
    setBusy(true);
    // A company server knows who is answering from their sign-in.
    const body = { id: item.id, ...(answer === 'approve' ? { confirm: true } : {}), ...(copy.field && text.trim() ? { reason: text } : {}), ...(asks ? { by, authority } : {}) };
    if (await perform(() => act(`inbox-${answer}`, body).then((r) => ({ ...r, ...SAID[answer] })), onDone)) {
      onClose();
      if (runs && now) void perform(() => act('role-run', { name: item.role }), onDone);
    }
    setBusy(false);
  };
  const blocked = busy || (answer === 'return' && !text.trim()) || (asks && !by.trim());
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>{copy.note}</DialogDescription></DialogHeader>
        {copy.field ? (
          <Field label={copy.field} hint={`${text.length} of ${copy.limit} characters`} htmlFor="answer-text">
            <Textarea id="answer-text" autoFocus maxLength={copy.limit} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        ) : null}
        {runs ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={now} onChange={(e) => setNow(e.target.checked)} />Run {who} now, so it answers right away</label> : null}
        {asks && item.owners ? <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your employee id" htmlFor="answer-by"><Input id="answer-by" value={by} onChange={(e) => setBy(e.target.value)} autoComplete="off" /></Field>
          <Field label="Answering as" htmlFor="answer-as"><NativeSelect id="answer-as" value={authority} onChange={(e) => setAuthority(e.target.value)}>{item.owners.map((o) => <option key={o}>{o}</option>)}</NativeSelect></Field>
        </div> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant={answer === 'reject' ? 'destructive' : 'default'} disabled={blocked} onClick={submit}>{busy ? 'Working' : copy.button}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
/** What the person is told; approving says what was made and where instead. */
const SAID: Record<Answer, { said?: string }> = { approve: {}, reject: { said: 'Removed from your Inbox' }, return: { said: 'Sent' }, done: { said: 'Done. Nothing was created or sent' } };

/** One thing a person can do with an item, and what it does. */
function Choice({ icon: Icon, label, does, main, onClick }: { icon: LucideIcon; label: string; does: string; main?: boolean; onClick: () => void }) {
  return (
    <li className="grid items-center gap-x-4 gap-y-1 py-2.5 @md:grid-cols-[13rem_1fr]">
      <Button variant={main ? 'default' : 'outline'} className="justify-start" onClick={onClick}><Icon />{label}</Button>
      <span className="text-sm text-muted-foreground">{does}</span>
    </li>
  );
}

function Detail({ item, settings, onChanged }: { item: InboxItem; settings: MySettings | undefined; onChanged: () => void }) {
  const [answer, setAnswer] = useState<Answer | null>(null), [making, setMaking] = useState(false);
  // Done in one click; the window opens only where the person has to say who they are.
  const asks = Boolean(item.owners) && !onHost, who = roleName(item.role), asked = item.kind === 'question';
  const finish = () => { if (asks) setAnswer('done'); else void perform(() => act('inbox-done', { id: item.id }).then((r) => ({ ...r, ...SAID.done })), onChanged); };
  if (item.post) return <PostById id={item.post} onChanged={onChanged} />;
  const d = item.draft, m = d ? MAKES[d.to] : undefined, own = item.kind === 'review' && !item.proposed;
  return (
    <Card className="@container flex flex-col" aria-labelledby="item-title">
      <div className="flex flex-col gap-3 border-b p-6">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant={toneOf(item.severity)} className="capitalize">{item.severity}</Badge>
          {answerable(item) ? <span>{KIND[item.kind] ?? item.kind}</span> : null}
          {item.status !== 'open' ? <Badge variant={toneOf(item.status)}>{statusOf(item)}</Badge> : null}
          <span className="ml-auto">{when(item.updatedAt)}</span>
        </div>
        <h2 id="item-title" className="text-xl font-semibold leading-snug tracking-tight">{item.title}</h2>
        <p className="text-sm text-muted-foreground">From the {who} assistant{item.to ? ` to ${roleName(item.to)}` : ''}{item.by ? ` · answered by ${item.by}` : ''}</p>
      </div>
      <div className="grid gap-5 p-6">
        {item.result ? (item.status === 'failed'
          ? <div role="alert" className="grid gap-1 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><p className="font-medium">It did not work, and nothing was created.</p><p className="break-words">{item.result}</p></div>
          : <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-success/10 px-3 py-2 text-sm text-success"><CircleCheck className="size-4" aria-hidden />{item.result}{item.url ? <a className="inline-flex items-center gap-1 font-medium underline" href={item.url} target="_blank" rel="noreferrer">Open it<ExternalLink className="size-3.5" aria-hidden /></a> : null}</p>) : null}
        {!answerable(item) && reasonOf(item) ? <p className="text-sm text-muted-foreground">You said: {reasonOf(item)}</p> : null}
        {(item.text ?? []).filter((l) => l !== item.title).map((l, i) => <p key={i} className="break-words leading-relaxed">{l}</p>)}
        {item.finding?.detail ? <p className="break-words leading-relaxed">{item.finding.detail}</p> : null}
        {item.finding?.evidence.length ? (
          <Section title="Where it was seen" level={3}>
            <ul className="grid gap-2">{item.finding.evidence.map((e, i) => (
              <li key={i} className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm"><FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="text-muted-foreground">{e.source}</span><code className="min-w-0 break-all font-mono text-xs">{e.ref}</code></li>
            ))}</ul>
          </Section>
        ) : null}
        {item.wouldWrite.length && answerable(item) ? (
          <Section title={item.message ? 'The message' : 'What it proposes'} level={3}>
            <p className="text-sm">{item.wouldWrite[0]}</p>
            {item.wouldWrite.some((l, i) => i > 0 && l.trim()) ? <div tabIndex={0} role="group" aria-label="What is written" className="max-h-56 overflow-auto rounded-lg border bg-muted/40 px-4 py-3 text-sm"><Markdown text={item.wouldWrite.slice(1).join('\n').trim()} /></div> : null}
          </Section>
        ) : null}
      </div>
      {answerable(item) ? (
        <div className="mt-auto border-t bg-muted/30 px-6 py-4">
          <h3 className="mb-1 text-sm font-medium">What do you want to do?</h3>
          <ul className="divide-y">
            {own ? <Choice main icon={Check} label={item.message ? 'Send the message' : 'Approve'} does={item.message ? 'Sends it once, as written above.' : `${item.wouldWrite[0] ?? 'Does what it proposes'}, once.`} onClick={() => setAnswer('approve')} /> : null}
            {item.proposed && d && m ? <Choice main icon={m.icon} label={item.again ? m.again : m.button} does={item.again ? `It is already ${item.again}, which is updated.` : `${m.does} You can change it first.`} onClick={() => setMaking(true)} /> : null}
            {asked ? <Choice main icon={CornerUpLeft} label="Answer it" does={`${who} reads your answer and works with it.`} onClick={() => setAnswer('return')} /> : null}
            {!item.proposed && !item.message && d ? <Choice icon={Plus} label="Create or send" does="Make a GitHub issue, a document, a Google Drive file or a message to yourself." onClick={() => setMaking(true)} /> : null}
            <Choice main={item.kind === 'notify'} icon={CheckCheck} label="Mark as done" does="You have seen it. Nothing is created or sent." onClick={finish} />
            {!asked && !item.to ? <Choice icon={CornerUpLeft} label="Ask for a change" does={item.message ? 'The agent is told what to change, and nothing is sent.' : `${who} is told what to change and brings it back.`} onClick={() => setAnswer('return')} /> : null}
            <Choice icon={ThumbsDown} label="Not useful" does="Removes it. It comes back only if it gets worse." onClick={() => setAnswer('reject')} />
          </ul>
        </div>
      ) : null}
      {answer ? <AnswerDialog item={item} answer={answer} onClose={() => setAnswer(null)} onDone={onChanged} /> : null}
      {making && d ? <MakeDialog id={item.id} draft={d} settings={settings} {...(item.again ? { again: item.again } : {})} {...(asks && item.owners ? { owners: item.owners } : {})} onClose={() => setMaking(false)} onDone={onChanged} /> : null}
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
  const done = show === 'done';
  const roles = useApi<{ roles: { name: string; title: string; state: string }[] }>(can('role') ? 'roles' : null);
  const params = new URLSearchParams();
  if (whose) params.set('role', whose);
  if (done) params.set('all', '1');
  const settings = useApi<MySettings>('my-settings').data;
  const inbox = useApi<InboxData>('inbox' + (params.size ? '?' + params : ''));
  // In a repository that was never set up, setup is the first thing to do; assistants come after it.
  const setup = useApi<{ isSetUp?: boolean }>(!onHost && !done && !whose && can('setup-start') && inbox.data?.items.length === 0 ? 'setup' : null).data;
  const items = useMemo(() => (inbox.data?.items ?? []).filter((i) => !done || !answerable(i)).sort((a, b) => (done ? 0 : (ORDER[a.severity] ?? 9) - (ORDER[b.severity] ?? 9)) || b.updatedAt - a.updatedAt), [inbox.data, done]);
  const [selected, setSelected] = useState<string | null>(query.get('item'));
  const list = useList(items, (i) => `${i.id} ${i.title} ${roleName(i.role)} ${i.severity} ${KIND[i.kind] ?? ''}`);
  const current = list.shown.find((i) => i.id === selected) ?? list.shown[0];
  useEffect(() => { if (selected && inbox.data && !items.some((i) => i.id === selected)) setSelected(null); }, [items, selected]);
  // On a phone the open item is under the list, so choosing one goes to it, and there is a way back.
  const listRef = useRef<HTMLDivElement>(null), openRef = useRef<HTMLDivElement>(null);
  const stacked = () => Boolean(listRef.current && openRef.current && openRef.current.offsetTop >= listRef.current.offsetTop + listRef.current.offsetHeight);
  const choose = (id: string) => { setSelected(id); if (stacked()) requestAnimationFrame(() => openRef.current?.scrollIntoView({ block: 'start' })); };
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'j' && e.key !== 'k') return;
    e.preventDefault();
    const at = list.shown.findIndex((i) => i.id === current?.id);
    const next = list.shown[Math.max(0, Math.min(list.shown.length - 1, at + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)))];
    if (next) { setSelected(next.id); document.getElementById('row-' + next.id)?.focus(); }
  };

  return (
    <>
      <PageHeader title="Inbox" description="What your assistants found or want to do, most urgent first. Nothing is created or sent until you say so." actions={
        <Picks label="Which items" value={show || 'open'} onChange={(v) => setQuery('show', v === 'open' ? '' : v)} options={[{ value: 'open', label: 'Open' }, { value: 'done', label: 'Done' }]} />} />
      <DecisionsWaiting />
      {inbox.data?.note ? <p className="mb-4 text-sm text-muted-foreground">{inbox.data.note}</p> : null}
      {inbox.error ? <ErrorState message={inbox.error} onRetry={inbox.reload} /> : !inbox.data ? <LoadingState /> : (
        <div className={cn('grid items-start gap-4', current && '@3xl:grid-cols-[minmax(320px,400px)_1fr]')}>
          <div ref={listRef} className="min-w-0 scroll-mt-20"><Card className="overflow-hidden">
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
                      <button id={'row-' + it.id} aria-current={active} onClick={() => choose(it.id)}
                        className={cn('flex w-full cursor-pointer flex-col gap-1.5 border-l-2 px-4 py-3 text-left transition-colors', active ? 'border-primary bg-accent/60' : 'border-transparent hover:bg-muted/50')}>
                        <span className="flex items-start gap-2"><span className={cn('mt-1.5 size-2 shrink-0 rounded-full', it.severity === 'critical' || it.severity === 'high' ? 'bg-destructive' : it.severity === 'medium' ? 'bg-warning' : 'bg-info')} aria-hidden />
                          <span className="font-medium leading-snug">{it.title}</span></span>
                        <span className="flex items-center gap-1.5 pl-4 text-xs text-muted-foreground"><span className="capitalize">{it.severity}</span>·<span>{roleName(it.role)}</span>·<span>{when(it.updatedAt)}</span></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : items.length ? <p className="px-5 py-8 text-center text-sm text-muted-foreground">Nothing matches. Try other words.</p> : setup?.isSetUp === false
              ? <EmptyState icon={InboxIcon} title="Start by setting up this repository" action={<Button onClick={() => navigate('/setup')}>Set up this repository</Button>}>Three short steps: your coding agent, a few rules for it, and a last look before anything is saved. What needs you appears here afterwards.</EmptyState>
              : <EmptyState icon={InboxIcon} title={done ? 'Nothing is done yet' : whose ? 'No notes wait for this assistant' : 'Nothing needs you right now'} action={!done && !whose && roles.data && !roles.data.roles.some((r) => r.state === 'on') && can('role') ? <Button onClick={() => navigate('/roles')}>Choose assistants</Button> : null}>{done ? 'What you answered is kept here, with what was made of it.' : 'When an assistant finds something, it appears here with what it would do.'}</EmptyState>}
            <Pager list={list} label="the Inbox" />
          </Card></div>
          {current ? <div ref={openRef} className="grid scroll-mt-20 gap-3">
            <Button variant="outline" size="sm" className="justify-self-start @3xl:hidden" onClick={() => listRef.current?.scrollIntoView({ block: 'start' })}><ArrowUp />Back to the list</Button>
            <Detail key={current.id} item={current} settings={settings} onChanged={inbox.reload} />
          </div>
            : null}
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
