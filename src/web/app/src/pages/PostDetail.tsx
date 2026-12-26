// One company post: what each account gets, with its pictures and videos, the answers a person can give, and where it went.
import { useState } from 'react';
import { Check, CornerUpLeft, ExternalLink, Pencil, RotateCw, ThumbsDown, Trash2 } from 'lucide-react';
import { act, useApi } from '../api.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, Textarea } from '../components/ui/input.tsx';
import { Loader, Notice, Section, perform } from '../components/app.tsx';
import { PLATFORM_NAMES } from './SocialAccounts.tsx';

export interface Media { url: string; type: string; alt: string; made: boolean; width?: number; height?: number }
export interface Variant { account: string; title?: string; text: string; media: Media[] }
export interface PostView {
  id: string; plan: string; topic: string; state: string; slot: number; accounts: string[]; problems: string[]; notes: string[]; version?: number; hash?: string; by?: string; used?: string[];
  variants: Variant[]; approvals: { by: string; at: number; via: string }[]; results: { account: string; state: string; at: number; url?: string; reason?: string; visibility?: string; metrics?: { at: number; views?: number; likes?: number; comments?: number; shares?: number; missing?: string } }[]; history: { at: number; what: string }[];
}
interface Company { asksWho: boolean; approvers?: string[] }

export const STATES: Record<string, { name: string; tone: Tone }> = {
  drafting: { name: 'Being written', tone: 'secondary' }, blocked: { name: 'Stopped', tone: 'destructive' }, waiting: { name: 'Waits for approval', tone: 'warning' }, approved: { name: 'Approved', tone: 'info' },
  published: { name: 'Published', tone: 'success' }, rejected: { name: 'Rejected', tone: 'secondary' }, skipped: { name: 'Skipped', tone: 'secondary' },
};
const RESULTS: Record<string, { name: string; tone: Tone }> = { sending: { name: 'Being sent', tone: 'info' }, published: { name: 'Published', tone: 'success' }, held: { name: 'Waiting', tone: 'warning' }, failed: { name: 'Not sent', tone: 'destructive' }, removed: { name: 'Taken down', tone: 'secondary' } };
const COUNTS = [['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares']] as const;
export const at = (t: number): string => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const accountName = (a: string): string => `${PLATFORM_NAMES[a.split(':')[0]!] ?? a}, ${a.split(':')[1]}`;

function MediaView({ media }: { media: Media[] }) {
  if (!media.length) return null;
  return (
    <div className={media.length > 1 ? 'grid grid-cols-2 gap-2' : 'grid'}>{media.map((m) => (
      <figure key={m.url} className="overflow-hidden rounded-lg border bg-muted/40">
        {m.type.startsWith('video/') ? <video controls preload="metadata" className="max-h-96 w-full" src={m.url} aria-label={m.alt} /> : <img src={m.url} alt={m.alt} width={m.width} height={m.height} loading="lazy" className="max-h-96 w-full object-contain" />}
        <figcaption className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">{m.made ? <Badge variant="warning">Made by a generator</Badge> : null}{m.alt}</figcaption>
      </figure>))}</div>
  );
}

type Answer = 'approve' | 'change' | 'reject' | 'remove';
function AnswerDialog({ post, company, answer, onClose, onDone }: { post: PostView; company: Company; answer: Answer; onClose: () => void; onDone: () => void }) {
  const [words, setWords] = useState('');
  const [by, setBy] = useState('me');
  const [busy, setBusy] = useState(false);
  const copy = {
    approve: { title: 'Approve this post?', button: 'Approve', note: `Exactly these words and pictures go to ${post.accounts.join(', ')} on ${at(post.slot)}. Any change needs a new approval.` },
    change: { title: 'Ask for a change', button: 'Send back', note: 'It is written again with your words and waits for an approval once more.' },
    reject: { title: 'Reject this post?', button: 'Reject', note: 'It is not published. The plan goes on with its next date.' },
    remove: { title: 'Take this post down?', button: 'Take it down', note: `It is deleted on ${post.results.filter((r) => r.state === 'published').map((r) => r.account).join(', ')}.` },
  }[answer];
  const needsWords = answer === 'change' || answer === 'reject';
  const go = async () => {
    setBusy(true);
    const ok = await perform(() => act(`social-${answer}`, { id: post.id, ...(answer === 'remove' ? {} : { hash: post.hash }), ...(needsWords ? { words } : { confirm: true }), ...(company.asksWho ? { by } : {}) }), onDone);
    if (ok) onClose();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>{copy.title}</DialogTitle><DialogDescription>{copy.note}</DialogDescription></DialogHeader>
        {answer === 'approve' && post.notes.length ? <Notice>{post.notes.join(' ')}</Notice> : null}
        {needsWords ? <Field label={answer === 'change' ? 'What to change' : 'Why'} htmlFor="post-words"><Textarea id="post-words" autoFocus maxLength={500} value={words} onChange={(e) => setWords(e.target.value)} /></Field> : null}
        {company.asksWho ? <Field label="Your employee id" htmlFor="post-by" hint={`Answered by ${company.approvers?.join(' or ')}; me is the person GitHub says is signed in here`}><Input id="post-by" value={by} onChange={(e) => setBy(e.target.value)} autoComplete="off" /></Field> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant={answer === 'reject' || answer === 'remove' ? 'destructive' : 'default'} disabled={busy || (needsWords && !words.trim()) || (company.asksWho && !by.trim())} onClick={() => void go()}>{copy.button}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ post, variant, company, onClose, onDone }: { post: PostView; variant: Variant; company: Company; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState(variant.text);
  const [title, setTitle] = useState(variant.title ?? '');
  const [by, setBy] = useState('me');
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>Your words for {accountName(variant.account)}</DialogTitle><DialogDescription>They are checked like any other and need an approval again.</DialogDescription></DialogHeader>
        {variant.title !== undefined ? <Field label="Title" htmlFor="edit-title"><Input id="edit-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field> : null}
        <Field label="Text" htmlFor="edit-text"><Textarea id="edit-text" rows={8} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        {company.asksWho ? <Field label="Your employee id" htmlFor="edit-by"><Input id="edit-by" value={by} onChange={(e) => setBy(e.target.value)} autoComplete="off" /></Field> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!text.trim() || (text === variant.text && title === (variant.title ?? ''))} onClick={async () => { if (await perform(() => act('social-edit', { id: post.id, account: variant.account, text, title, ...(company.asksWho ? { by } : {}) }), onDone)) onClose(); }}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PostDetail({ post, company, onChanged }: { post: PostView; company: Company; onChanged: () => void }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [edit, setEdit] = useState<Variant | null>(null);
  const state = STATES[post.state] ?? { name: post.state, tone: 'secondary' as Tone };
  const editable = ['waiting', 'approved', 'blocked'].includes(post.state) && !post.results.length;
  const missed = post.results.some((r) => r.state === 'failed' || r.state === 'held');
  return (
    <Card className="flex flex-col" aria-labelledby={`title-${post.id}`}>
      <div className="grid gap-3 border-b p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge variant={state.tone}>{state.name}</Badge><span>{at(post.slot)}</span><span className="ml-auto">{post.id}{post.version ? `, version ${post.version}` : ''}</span></div>
        <h2 id={`title-${post.id}`} className="text-xl font-semibold leading-snug tracking-tight">{post.topic}</h2>
        {post.notes.map((n) => <Notice key={n}>{n}</Notice>)}
        {post.problems.length ? <ul className="grid gap-1 text-sm text-destructive">{post.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
      </div>
      <div className="grid gap-6 p-5 sm:p-6">
        {post.variants.length ? <ul aria-label="What each account gets" className="grid gap-4 @5xl:grid-cols-2">{post.variants.map((v) => {
          const r = post.results.find((x) => x.account === v.account);
          return (
            <li key={v.account} className="grid content-start gap-3 rounded-xl border p-4">
              <div className="flex items-center gap-2"><h3 className="text-sm font-medium">{accountName(v.account)}</h3>{r ? <Badge variant={RESULTS[r.state]?.tone ?? 'secondary'} className="ml-auto">{RESULTS[r.state]?.name ?? r.state}</Badge> : editable ? <Button size="sm" variant="ghost" className="ml-auto" aria-label={`Edit the words for ${v.account}`} onClick={() => setEdit(v)}><Pencil />Edit</Button> : null}</div>
              {v.title ? <p className="font-medium">{v.title}</p> : null}
              <p className="whitespace-pre-wrap break-words leading-relaxed">{v.text}</p>
              <MediaView media={v.media} />
              {r?.url ? <a className="inline-flex w-fit items-center gap-1 text-sm underline underline-offset-4" href={r.url} target="_blank" rel="noreferrer">See it on {PLATFORM_NAMES[v.account.split(':')[0]!]}<ExternalLink className="size-3.5" aria-hidden /></a> : null}
              {r?.visibility ? <p className="text-sm text-warning">Seen by {r.visibility}</p> : null}
              {r?.metrics ? <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">{COUNTS.flatMap(([k, name]) => (r.metrics![k] === undefined ? [] : [<div key={k} className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">{name}</dt><dd className="font-medium tabular-nums">{r.metrics![k]!.toLocaleString()}</dd></div>]))}{r.metrics.missing ? <div className="text-muted-foreground"><dt className="sr-only">No counts</dt><dd>No counts: {r.metrics.missing}</dd></div> : null}</dl> : null}
              {r?.reason && r.state !== 'published' ? <p className="text-sm text-muted-foreground">{r.reason}</p> : null}
            </li>);
        })}</ul> : <p className="text-muted-foreground">Nothing is written yet.</p>}
        {post.used?.length ? <Section title="Written from"><p className="text-sm text-muted-foreground">{post.used.join(', ')}</p></Section> : null}
        <Section title="History"><ol className="grid gap-1.5 text-sm">{[...post.history].reverse().map((h, i) => <li key={i} className="grid gap-x-3 sm:grid-cols-[150px_1fr]"><time className="text-muted-foreground">{at(h.at)}</time><span className="break-words">{h.what}</span></li>)}</ol></Section>
      </div>
      {['waiting', 'approved', 'blocked'].includes(post.state) || missed || post.results.some((r) => r.state === 'published') ? (
        <div className="mt-auto flex flex-wrap gap-2 border-t bg-muted/30 px-5 py-4 sm:px-6">
          {post.state === 'waiting' ? <Button onClick={() => setAnswer('approve')}><Check />Approve</Button> : null}
          {editable ? <Button variant="outline" onClick={() => setAnswer('change')}><CornerUpLeft />Ask for a change</Button> : null}
          {editable ? <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setAnswer('reject')}><ThumbsDown />Reject</Button> : null}
          {missed ? <Button variant="outline" onClick={() => void perform(() => act('social-retry', { id: post.id }), onChanged)}><RotateCw />Send again where it did not arrive</Button> : null}
          {post.results.some((r) => r.state === 'published') ? <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setAnswer('remove')}><Trash2 />Take it down</Button> : null}
        </div>) : null}
      {answer ? <AnswerDialog post={post} company={company} answer={answer} onClose={() => setAnswer(null)} onDone={onChanged} /> : null}
      {edit ? <EditDialog post={post} variant={edit} company={company} onClose={() => setEdit(null)} onDone={onChanged} /> : null}
    </Card>
  );
}

/** The same post in the Inbox, read by its id. */
export function PostById({ id, onChanged }: { id: string; onChanged: () => void }) {
  const data = useApi<Company & { post: PostView }>('social-post?id=' + encodeURIComponent(id));
  return <Loader loaded={data}>{(d) => <PostDetail post={d.post} company={d} onChanged={() => { data.reload(); onChanged(); }} />}</Loader>;
}
