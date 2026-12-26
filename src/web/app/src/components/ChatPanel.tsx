// The chat, opened from the top bar on every page: questions about the company, answered from what this person may read.
// It sits beside the page, not over it, so the side menu stays in reach; its edge resizes it and it can fill the page.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, Check, CircleAlert, FileText, History, LoaderCircle, MessageCircle, Pencil, Plus, RefreshCw, Send, Square, Trash2, UserPen } from 'lucide-react';
import { toast } from 'sonner';
import { act, ApiError, onHost, read, useApi } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { NativeSelect, Textarea } from './ui/input.tsx';
import { FormAction } from './forms.tsx';
import type { MySettings } from './choices.tsx';
import { Link } from './Link.tsx';
import { CopyButton, Markdown, type Cites } from './Markdown.tsx';
import { SidePanel } from './SidePanel.tsx';

type State = 'thinking' | 'waiting' | 'answered' | 'failed' | 'stopped';
interface Message { id: string; question: string; as?: string; role?: string; state: State; answer?: string; sources?: string[]; cites?: Cites; notes?: string[] }
interface Talk { id: string; title: string; at: number; count: number }
interface Chat { messages: Message[]; talk?: string; talks?: Talk[]; ready: boolean; answers: 'server' | 'computer'; assistants?: { name: string; title: string }[] }
interface Step { text: string; done: boolean }
interface Progress { id: string; state: State; rev: number; gen: number; from: number; text: string; steps: Step[] }
interface Live { id: string; text: string; steps: Step[] }

const STARTERS = ['What was decided lately, and who approved it?', 'Which open issues matter most now, and who has them?', 'Who is responsible for each product?'];
const LONGEST = 8_000;
/** What was typed and not sent, so closing the panel does not lose it. Kept in this page only. */
let draft = '';
const open = (s: State | undefined): boolean => s === 'thinking' || s === 'waiting';

/** The answer to `id` as it is written. One request waits for the next words, so nothing is asked again and again. */
function useLive(id: string | undefined, ended: () => void): Live | undefined {
  const [live, setLive] = useState<Live>();
  useEffect(() => {
    if (!id) return;
    let on = true;
    void (async () => {
      let rev = 0, gen = 0, text = '';
      while (on) {
        try {
          const p = JSON.parse(await read(`chat-follow?id=${encodeURIComponent(id)}&rev=${rev}&gen=${gen}&have=${text.length}`)) as Progress;
          if (!on) return;
          // A server that answers at once with nothing new is not asked again at once.
          const same = rev > 0 && p.rev === rev && open(p.state);
          text = text.slice(0, p.from) + p.text; rev = p.rev; gen = p.gen;
          setLive({ id, text, steps: p.steps });
          if (!open(p.state)) return ended();
          if (same) await new Promise((ok) => setTimeout(ok, 500));
        } catch (e) {
          if (!on) return;
          const status = (e as ApiError).status;
          if (status === 401 || status === 404) return ended();
          await new Promise((ok) => setTimeout(ok, 2_000));
        }
      }
    })();
    return () => { on = false; };
  }, [id, ended]);
  return live?.id === id ? live : undefined;
}

function Steps({ steps }: { steps: Step[] }) {
  return <ul className="grid gap-1 text-xs text-muted-foreground">{steps.map((s, i) => <li key={i} className="flex items-start gap-2">{s.done ? <Check className="mt-0.5 size-3 shrink-0 text-success" aria-hidden /> : <LoaderCircle className="mt-0.5 size-3 shrink-0 animate-spin" aria-hidden />}<span className="min-w-0 break-words">{s.text}</span></li>)}</ul>;
}

const place = 'flex max-w-full cursor-pointer items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground';
/** Opens a place where it lives: a page of this app here, GitHub or Drive in a new tab. */
function Open({ url, children, className }: { url: string; children: ReactNode; className?: string }) {
  return url.startsWith('/') ? <Link to={url} className={className}>{children}</Link> : <a href={url} target="_blank" rel="noreferrer noopener" className={className}>{children}<span className="sr-only"> (opens another site)</span></a>;
}

/** A file that is only on this computer has no address, so its words are shown here. */
function SourceDialog({ m, n, close }: { m: Message; n: string; close: () => void }) {
  const s = useApi<{ ref: string; text: string }>(`chat-source?id=${encodeURIComponent(m.id)}&n=${encodeURIComponent(n)}`);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle className="break-words">{m.cites?.[n]?.ref}</DialogTitle><DialogDescription>Source {n}, as the file is now.</DialogDescription></DialogHeader>
        {s.error ? <p role="alert" className="text-sm text-destructive">{s.error}</p> : !s.data ? <p className="text-sm text-muted-foreground">Loading</p>
          : <pre tabIndex={0} aria-label="What it says" className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 font-sans text-sm">{s.data.text}</pre>}
      </DialogContent>
    </Dialog>
  );
}

function Sources({ m, show }: { m: Message; show: (n: string) => void }) {
  // One place may stand under several numbers; it is listed once, with all of them.
  const by = new Map<string, { url?: string; ns: string[] }>();
  for (const [n, c] of Object.entries(m.cites ?? {})) { const had = by.get(c.ref); if (had) had.ns.push(n); else by.set(c.ref, { ...(c.url ? { url: c.url } : {}), ns: [n] }); }
  if (!by.size) for (const s of m.sources ?? []) by.set(s, { ns: [] });
  if (!by.size) return null;
  return (
    <ul aria-label="Where this comes from" className="flex flex-wrap gap-1.5">{[...by].map(([ref, s]) => (
      <li key={ref} className="max-w-full" title={ref}>
        {s.url ? <Open url={s.url} className={place}><span className="font-medium">{s.ns.join(', ')}</span><span className="truncate underline">{ref}</span></Open>
          : s.ns.length ? <button type="button" className={place} onClick={() => show(s.ns[0]!)}><span className="font-medium">{s.ns.join(', ')}</span><span className="truncate underline">{ref}</span></button>
            : <span className={cn(place, 'cursor-default')}><FileText className="size-3 shrink-0" aria-hidden /><span className="truncate">{ref}</span></span>}
      </li>))}
    </ul>
  );
}

function Answer({ m, live, last, again }: { m: Message; live: Live | undefined; last: boolean; again: () => void }) {
  const [source, setSource] = useState<string>();
  if (open(m.state)) {
    return (
      <div className="grid gap-3">
        {m.state === 'waiting' ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Waiting for OneCrew OS on your computer to answer</p>
          : <Steps steps={live?.steps.length ? live.steps : [{ text: 'Reading what you have access to', done: false }]} />}
        {live?.text ? <Markdown text={live.text} /> : null}
      </div>
    );
  }
  const retry = <Button variant="ghost" size="icon-sm" aria-label="Ask this again" title="Ask this again" onClick={again}><RefreshCw /></Button>;
  if (m.state === 'failed') return <div className="flex items-start gap-1"><p role="alert" className="flex min-w-0 flex-1 items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0 break-words">{m.answer}</span></p>{last ? retry : null}</div>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {m.answer ? <Markdown text={m.answer} {...(m.cites ? { cites: m.cites, show: setSource } : {})} /> : null}
      {source ? <SourceDialog m={m} n={source} close={() => setSource(undefined)} /> : null}
      {m.state === 'stopped' ? <p className="text-xs text-muted-foreground">You stopped this answer.</p> : null}
      <Sources m={m} show={setSource} />
      {m.notes?.length ? <details className="text-xs text-warning"><summary className="cursor-pointer">Not everything could be read ({m.notes.length})</summary><ul className="mt-1 grid gap-1 pl-4">{m.notes.map((n) => <li key={n} className="list-disc break-words">{n}</li>)}</ul></details> : null}
      <div className="-ml-2 flex items-center">{m.answer ? <CopyButton text={m.answer} label="Copy the answer" /> : null}{last ? retry : null}</div>
    </div>
  );
}

function Talks({ talks, now, pick, remove }: { talks: Talk[]; now: string | undefined; pick: (id: string) => void; remove: (id: string) => void }) {
  const [sure, setSure] = useState<string>();
  if (!talks.length) return <p className="p-5 text-sm text-muted-foreground">No conversations yet.</p>;
  return (
    <ul aria-label="Your conversations" className="grid content-start gap-0.5 overflow-y-auto p-2">{talks.map((t) => (
      <li key={t.id} className={cn('flex min-h-10 items-center gap-1 rounded-md pr-1 hover:bg-muted', t.id === now && 'bg-muted')}>
        <button type="button" aria-current={t.id === now || undefined} className="grid min-w-0 flex-1 px-3 py-1.5 text-left" onClick={() => pick(t.id)}>
          <span className="truncate text-sm">{t.title}</span>
          <span className="text-xs text-muted-foreground">{new Date(t.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}, {t.count === 1 ? '1 question' : `${t.count} questions`}</span>
        </button>
        {sure === t.id ? <Button size="sm" variant="destructive" autoFocus onBlur={() => setSure(undefined)} onClick={() => remove(t.id)}>Delete</Button>
          : <Button size="icon-sm" variant="ghost" aria-label={`Delete: ${t.title}`} onClick={() => setSure(t.id)}><Trash2 /></Button>}
      </li>))}
    </ul>
  );
}

export function ChatPanel({ full, setFull, onClose, start }: { start?: { ask: string; as: string }; full: boolean; setFull: (f: boolean) => void; onClose: () => void }) {
  /** The conversation on show: one by its id, `new` for one not begun, or the latest. */
  const [talk, setTalk] = useState<string | undefined>(start?.ask ? 'new' : undefined);
  const chat = useApi<Chat>(talk ? `chat?talk=${encodeURIComponent(talk)}` : 'chat');
  const [text, setText] = useState(start?.ask || draft);
  const [as, setAs] = useState(start?.as ?? '');
  const [instead, setInstead] = useState<string>();
  const [listing, setListing] = useState(false);
  const mine = useApi<MySettings>('my-settings');
  const [busy, setBusy] = useState(false);
  const [below, setBelow] = useState(false);
  const scroller = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), near = useRef(true);
  const { reload } = chat;
  // While another conversation loads the one before is still in `data`; it is not shown under the new one's name.
  const settled = !talk || !chat.data || (talk === 'new' ? !chat.data.talk : chat.data.talk === talk || !chat.data.talk);
  const messages = settled ? chat.data?.messages ?? [] : [], last = messages.at(-1), pending = open(last?.state);
  const live = useLive(pending ? last?.id : undefined, reload);

  useEffect(() => { draft = text; }, [text]);
  const down = useCallback(() => { const s = scroller.current; if (s) s.scrollTop = s.scrollHeight; near.current = true; setBelow(false); }, []);
  // New words move the page only for somebody who is reading at the end.
  useLayoutEffect(() => { if (near.current) down(); else setBelow(true); }, [live?.text, live?.steps.length, messages.length, last?.state, down]);
  const scrolled = () => { const s = scroller.current!; near.current = s.scrollHeight - s.scrollTop - s.clientHeight < 60; if (near.current) setBelow(false); };

  const show = (id: string) => { near.current = true; setTalk(id); setListing(false); setInstead(undefined); if (id === 'new') box.current?.focus(); };
  const ask = async (question: string, o: { instead?: string; as?: string } = {}) => {
    if (!question.trim() || busy || pending) return;
    setBusy(true);
    const who = o.as ?? as, replaces = o.instead ?? instead, where = talk ?? chat.data?.talk;
    try {
      const r = await act<{ talk?: string }>('chat-ask', { question: question.trim(), ...(who ? { as: who } : {}), ...(where ? { talk: where } : {}), ...(replaces ? { instead: replaces } : {}) });
      if (!o.instead) setText('');
      setInstead(undefined); near.current = true;
      if (r?.talk && r.talk !== talk) setTalk(r.talk); else reload();
    } catch (e) { toast.error('Not sent', { description: (e as Error).message }); } finally { setBusy(false); }
  };
  const stop = () => void act('chat-stop', { id: last!.id }).then(reload, (e: Error) => toast.error('Not stopped', { description: e.message }));
  const remove = (id: string) => void act('chat-clear', { talk: id }).then(() => { if (id === (talk ?? chat.data?.talk)) setTalk(undefined); reload(); }, (e: Error) => toast.error('Not deleted', { description: e.message }));
  const talks = <Talks talks={chat.data?.talks ?? []} now={chat.data?.talk} pick={show} remove={remove} />;
  const tooLong = text.trim().length > LONGEST;

  return (
    <SidePanel label="Chat" icon={MessageCircle} title="Ask about your company" about="Answered only from what you have access to. Only you see your questions." widthKey="onecrew.chat.width" start={440} full={full} setFull={setFull} onClose={onClose}
      actions={<>
        <Button size="icon-sm" variant="ghost" aria-label="New conversation" title="New conversation" onClick={() => show('new')}><Plus /></Button>
        <Button size="icon-sm" variant="ghost" aria-label="Your conversations" title="Your conversations" aria-pressed={listing} className={full ? 'md:hidden' : undefined} onClick={() => setListing((l) => !l)}><History /></Button>
      </>}>
      <div className="flex min-h-0 flex-1">
        {full ? <nav aria-label="Conversations" className="hidden w-64 shrink-0 flex-col border-r md:flex">{talks}</nav> : null}
        {listing ? <div className={cn('flex min-w-0 flex-1 flex-col', full && 'md:hidden')}>{talks}</div> : null}
        <div className={cn('min-h-0 min-w-0 flex-1 flex-col', listing ? (full ? 'hidden md:flex' : 'hidden') : 'flex')}>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={scroller} onScroll={scrolled} tabIndex={0} role="region" aria-label="Conversation" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
              <div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-6">
                {chat.error ? <p role="alert" className="text-sm text-destructive">{chat.error}</p> : null}
                {chat.data && !chat.data.ready ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">No coding agent is connected to answer. <Link to="/agents" className="font-medium underline" onClick={onClose}>Connect one</Link></p> : null}
                {chat.data && chat.data.ready && onHost && chat.data.answers === 'computer' ? <p className="rounded-lg bg-info/10 px-3 py-2 text-sm text-info">This server has no agent of its own, so your computer answers. Keep OneCrew OS open there, connected to this server.</p> : null}
                {!chat.data && !chat.error || !settled ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Loading</p> : null}
                {chat.data && settled && !messages.length ? <div className="grid gap-2"><p className="text-sm text-muted-foreground">It reads your repositories, GitHub issues, pull requests and boards, company records, and the documents in your connected Google Drive. Try one of these:</p>{STARTERS.map((s) => <Button key={s} variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" disabled={!chat.data?.ready || busy} onClick={() => void ask(s)}>{s}</Button>)}</div> : null}
                {messages.map((m) => (
                  <article key={m.id} aria-label={m.question.slice(0, 80)} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                    <div className="group ml-8 grid min-w-0 justify-items-end gap-1">
                      {m.as ? <p className="text-xs text-muted-foreground">To {m.as}</p> : null}
                      <p className="max-w-full whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{m.question}</p>
                      {m === last && !pending ? <Button size="icon-sm" variant="ghost" aria-label="Change this question" title="Change this question" onClick={() => { setInstead(m.id); setText(m.question); setAs(m.role ?? ''); box.current?.focus(); }}><Pencil /></Button> : null}
                    </div>
                    <Answer m={m} live={m === last ? live : undefined} last={m === last} again={() => void ask(m.question, { instead: m.id, as: m.role ?? '' })} />
                  </article>))}
              </div>
            </div>
            {below ? <Button size="sm" variant="outline" className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-card shadow-md" onClick={down}><ArrowDown />Jump to latest</Button> : null}
            <p role="status" className="sr-only">{pending ? (live?.text ? 'The answer is being written' : 'Reading what you have access to') : last?.state === 'answered' ? 'The answer is ready' : ''}</p>
          </div>
          <form className="border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
            <div className="mx-auto grid w-full max-w-3xl gap-2">
              {instead ? <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">Your last question is replaced.<Button type="button" size="sm" variant="ghost" onClick={() => { setInstead(undefined); setText(''); }}>Cancel</Button></p> : null}
              <Textarea ref={box} autoFocus aria-label="Your question" rows={2} value={text} placeholder="Ask a question…" className="field-sizing-content max-h-48 min-h-16 resize-none text-base sm:text-sm" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!tooLong) void ask(text); } }} />
              {tooLong ? <p role="alert" className="text-xs text-destructive">{text.trim().length - LONGEST} characters too long.</p> : null}
              <div className="flex flex-wrap items-center gap-2">
                {chat.data?.assistants?.length ? <NativeSelect aria-label="Who answers" className="h-8 w-36 text-xs" value={as} onChange={(e) => setAs(e.target.value)}><option value="">Company chat</option>{chat.data.assistants.map((a) => <option key={a.name} value={a.name}>{a.title}</option>)}</NativeSelect> : null}
                {mine.data ? <FormAction action="my-words" label="Your instructions" size="sm" variant="ghost" icon={UserPen} title="How the chat answers you" submit="Save" onDone={mine.reload} description="Only yours. It knows your role, teams and what you may read already." fields={[{ name: 'chat', label: 'Your instructions', kind: 'area', value: mine.data.words.chat, placeholder: 'Answer in short lists. I look after the web shop.' }]} /> : null}
                {pending ? <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={stop}><Square />Stop</Button>
                  : <Button type="submit" size="sm" className="ml-auto" disabled={!text.trim() || tooLong || busy || chat.data?.ready === false}><Send />Ask</Button>}
              </div>
            </div>
          </form>
        </div>
      </div>
    </SidePanel>
  );
}
