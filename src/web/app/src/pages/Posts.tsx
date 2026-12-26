// Posts: what goes out and when, each post with its preview and answers, and the plans they come from.
import { Picks } from '../components/Picks.tsx';
import { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Megaphone, Pause, Play } from 'lucide-react';
import { act, useApi } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';

import { EmptyState, Loader, Notice, PageHeader, perform } from '../components/app.tsx';
import { Listed } from '../components/list.tsx';
import { FormAction } from '../components/forms.tsx';
import { at, PostDetail, STATES, type PostView } from './PostDetail.tsx';

interface Plan { id: string; topic: string; accounts: string[]; at: string; paused: boolean; late: string; owner?: string; ahead: number[] }
interface Data { connected?: string[]; now: number; paused: boolean; asksWho: boolean; approvers?: string[]; plans: Plan[]; posts: PostView[] }
interface Entry { when: number; topic: string; post?: PostView; plan: string }

const dayOf = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const clock = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** Monday first; six weeks at most. */
function weeks(month: Date): Date[][] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1), start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const out: Date[][] = [];
  for (const d = new Date(start); out.length < 6 && (out.length === 0 || d.getMonth() === month.getMonth());) out.push(Array.from({ length: 7 }, () => { const x = new Date(d); d.setDate(d.getDate() + 1); return x; }));
  return out;
}

const Pill = ({ e, onOpen }: { e: Entry; onOpen: (id: string) => void }) => e.post
  ? <button type="button" onClick={() => onOpen(e.post!.id)} className="flex w-full items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-left text-xs shadow-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"><span className={cn('size-2 shrink-0 rounded-full', DOTS[STATES[e.post.state]?.tone ?? 'secondary'])} aria-hidden /><span className="truncate">{clock(e.when)} {e.topic}</span><span className="sr-only">, {STATES[e.post.state]?.name}</span></button>
  : <p className="truncate rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground">{clock(e.when)} {e.topic}</p>;
const DOTS: Record<string, string> = { success: 'bg-success', warning: 'bg-warning', destructive: 'bg-destructive', info: 'bg-primary', secondary: 'bg-muted-foreground' };

function Calendar({ entries, now, onOpen }: { entries: Entry[]; now: number; onOpen: (id: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const byDay = useMemo(() => { const m = new Map<string, Entry[]>(); for (const e of entries) m.set(dayOf(e.when), [...(m.get(dayOf(e.when)) ?? []), e]); return m; }, [entries]);
  const move = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const inMonth = entries.filter((e) => { const d = new Date(e.when); return d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear(); });
  const grid = weeks(month);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b p-3"><h2 className="px-2 font-medium" aria-live="polite">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <Button size="sm" variant="ghost" className="ml-auto" aria-label="Earlier month" onClick={() => move(-1)}><ChevronLeft /></Button><Button size="sm" variant="ghost" aria-label="Later month" onClick={() => move(1)}><ChevronRight /></Button></div>
      <table className="hidden w-full table-fixed @2xl:table"><thead><tr>{grid[0]!.map((d) => <th key={d.getDay()} scope="col" className="border-b px-2 py-2 text-left text-xs font-medium text-muted-foreground">{d.toLocaleDateString(undefined, { weekday: 'short' })}</th>)}</tr></thead>
        <tbody>{grid.map((w) => <tr key={w[0]!.getTime()}>{w.map((d) => (
          <td key={d.getTime()} className={cn('h-28 border-b border-r p-1.5 align-top last:border-r-0', d.getMonth() !== month.getMonth() && 'bg-muted/30 text-muted-foreground')}>
            <time dateTime={d.toISOString().slice(0, 10)} className={cn('mb-1 inline-grid size-6 place-items-center rounded-full text-xs', dayOf(d.getTime()) === dayOf(now) && 'bg-primary font-medium text-primary-foreground')}>{d.getDate()}</time>
            <div className="grid gap-1">{(byDay.get(dayOf(d.getTime())) ?? []).map((e, i) => <Pill key={i} e={e} onOpen={onOpen} />)}</div>
          </td>))}</tr>)}</tbody></table>
      {/* A month does not fit a phone, so there it is a list of the days that have something. */}
      <ul className="divide-y @2xl:hidden" aria-label="Posts this month">{inMonth.length ? inMonth.map((e, i) => <li key={i} className="grid gap-1 p-3"><span className="text-xs text-muted-foreground">{new Date(e.when).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</span><Pill e={e} onOpen={onOpen} /></li>) : <li className="p-6 text-center text-sm text-muted-foreground">Nothing this month</li>}</ul>
    </Card>
  );
}

function PlanPosts({ d, variant, onDone }: { d: Data; variant?: 'default' | 'outline'; onDone: () => void }) {
  const known = d.connected ?? [];
  return <FormAction action="social-plan-add" label="Plan posts" variant={variant} title="Plan posts" submit="Plan" onDone={onDone} description="Each post is written from your documents before its time, and waits for a person's approval."
    fields={[
      { name: 'topic', label: 'What the posts are about', required: true },
      { name: 'accounts', label: 'Where', required: true, placeholder: 'linkedin:mycompany', value: known.length === 1 ? known[0]! : '', hint: known.length ? `Separated by commas. Connected: ${known.join(', ')}` : 'Platform and name, separated by commas. Connect the account under Connections before the first post' },
      { name: 'at', label: 'When', required: true, value: 'weekly mon 09:00', hint: 'daily 09:00, weekdays 09:00, weekly mon 09:00, or once 2027-01-10 09:00' },
      { name: 'documents', label: 'Written from', hint: 'Files in this repository, separated by commas. Empty searches your documents for the topic' },
      { name: 'tone', label: 'Tone' },
      { name: 'brand', label: 'Use pictures from the brand kit', kind: 'check' },
      { name: 'generate', label: 'Generate a picture', kind: 'check' },
      ...(d.asksWho ? [{ name: 'by', label: 'Your employee id', hint: 'Who owns this plan. Or me, for your GitHub sign-in', required: true }] : []),
    ]} />;
}

function Plans({ d, plans, onChanged }: { d: Data; plans: Plan[]; onChanged: () => void }) {
  const [drop, setDrop] = useState<Plan | null>(null);
  if (!plans.length) return <Card><EmptyState icon={CalendarDays} title="No plan yet" action={<PlanPosts d={d} onDone={onChanged} />}>Say once what to post about, where and when.</EmptyState></Card>;
  return (
    <><Listed items={plans} text={(p) => `${p.topic} ${p.accounts.join(' ')} ${p.owner ?? ''}`} label="plans" size={12} loose>{(shown) => <ul aria-label="Plans" className="grid gap-4 @3xl:grid-cols-2">{shown.map((p) => (
      <li key={p.id}><Card className="grid h-full content-start gap-3 p-5">
        <div className="flex items-start gap-2"><h3 className="font-medium leading-snug">{p.topic}</h3><Badge className="ml-auto" variant={p.paused ? 'secondary' : 'success'}>{p.paused ? 'Paused' : 'On'}</Badge></div>
        <p className="text-sm text-muted-foreground">{p.accounts.join(', ')}</p>
        <p className="text-sm text-muted-foreground">{p.at}{p.ahead[0] ? `. Next: ${at(p.ahead[0])}` : p.paused ? '' : '. No date left'}{p.owner ? `. Owned by ${p.owner}` : ''}</p>
        <div className="mt-auto flex gap-2"><Button size="sm" variant="outline" onClick={() => void perform(() => act('social-plan-pause', { id: p.id, on: !p.paused }), onChanged)}>{p.paused ? <Play /> : <Pause />}{p.paused ? 'Turn on' : 'Pause'}</Button><Button size="sm" variant="ghost" onClick={() => setDrop(p)}>Remove</Button></div>
      </Card></li>))}</ul>}</Listed>
      {drop ? <Dialog open onOpenChange={(o) => { if (!o) setDrop(null); }}><DialogContent><DialogHeader><DialogTitle>Remove this plan?</DialogTitle><DialogDescription>No new posts are made for "{drop.topic}". Posts already made from it stay.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setDrop(null)}>Cancel</Button><Button variant="destructive" onClick={async () => { if (await perform(() => act('social-plan-remove', { id: drop.id, confirm: true }), onChanged)) setDrop(null); }}>Remove</Button></DialogFooter></DialogContent></Dialog> : null}</>
  );
}

const VIEWS = ['calendar', 'list', 'plans'] as const;
export function PostsPage() {
  const data = useApi<Data>('social-posts');
  const { query } = useLocation();
  const view = VIEWS.find((v) => v === query.get('view')) ?? 'calendar';
  const open = query.get('post');
  const paused = data.data?.paused === true;
  return (
    <>
      <PageHeader icon={Megaphone} title="Posts" description="What your company publishes, and when. Nothing goes out before a person approved it." actions={<>
        <Picks label="How to show the posts" value={view} onChange={(v) => setQuery('view', v === 'calendar' ? '' : v)} options={[{ value: 'calendar', label: 'Calendar' }, { value: 'list', label: 'List' }, { value: 'plans', label: 'Plans' }]} />
        <Button variant={paused ? 'default' : 'outline'} disabled={!data.data} onClick={() => void perform(() => act('social-pause', { on: !paused }), data.reload)}>{paused ? <Play /> : <Pause />}{paused ? 'Resume publishing' : 'Pause publishing'}</Button>
        {data.data && (data.data.posts.length || data.data.plans.length) ? <PlanPosts d={data.data} variant="default" onDone={data.reload} /> : null}</>} />
      {paused ? <div className="mb-4"><Notice>Publishing is paused. Drafts and approvals go on.</Notice></div> : null}
      <Loader loaded={data}>{(d) => {
        const post = d.posts.find((p) => p.id === open);
        if (post) return <div className="grid gap-4"><Button variant="ghost" size="sm" className="w-fit" onClick={() => setQuery('post', '')}><ChevronLeft />All posts</Button><PostDetail post={post} company={d} onChanged={data.reload} /></div>;
        if (view === 'plans') return <Plans d={d} plans={d.plans} onChanged={data.reload} />;
        const entries: Entry[] = [...d.posts.map((p) => ({ when: p.slot, topic: p.topic, post: p, plan: p.plan })), ...d.plans.flatMap((p) => p.ahead.map((when) => ({ when, topic: p.topic, plan: p.id })))].sort((a, b) => a.when - b.when);
        if (!entries.length) return <Card><EmptyState icon={Megaphone} title="No posts yet" action={<PlanPosts d={d} variant="default" onDone={data.reload} />}>Plan one, and it is written from your own documents a day before its time.</EmptyState></Card>;
        if (view === 'calendar') return <Calendar entries={entries} now={d.now} onOpen={(id) => setQuery('post', id)} />;
        return <Card className="overflow-hidden"><Listed items={[...d.posts].sort((a, b) => b.slot - a.slot)} text={(p) => `${p.topic} ${p.accounts.join(' ')} ${STATES[p.state]?.name ?? p.state}`} label="posts" filter={{ label: 'State', of: (p) => p.state, name: (s) => STATES[s as PostView['state']]?.name ?? s }}>{(shown) => <ul aria-label="Posts" className="divide-y">{shown.map((p) => (
          <li key={p.id}><button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring" onClick={() => setQuery('post', p.id)}>
            <Badge variant={STATES[p.state]?.tone ?? 'secondary'}>{STATES[p.state]?.name ?? p.state}</Badge><span className="font-medium">{p.topic}</span><span className="text-sm text-muted-foreground sm:ml-auto">{p.accounts.join(', ')}</span><time className="text-sm text-muted-foreground">{at(p.slot)}</time></button></li>))}</ul>}</Listed></Card>;
      }}</Loader>
    </>
  );
}
