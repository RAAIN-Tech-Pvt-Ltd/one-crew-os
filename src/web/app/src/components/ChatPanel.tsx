// The chat, opened from the top bar on every page: questions about the company, answered from what this person may read.
// It sits beside the page, not over it, so the side menu stays in reach; its edge resizes it and it can fill the page.
import { useEffect, useRef, useState } from 'react';
import { CircleAlert, FileText, LoaderCircle, MessageCircle, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { act, onHost, useApi } from '../api.ts';
import { Button } from './ui/button.tsx';
import { Textarea } from './ui/input.tsx';
import { Link } from './Link.tsx';
import { Markdown } from './Markdown.tsx';
import { SidePanel } from './SidePanel.tsx';

interface Message { id: string; question: string; state: 'thinking' | 'waiting' | 'answered' | 'failed'; answer?: string; sources?: string[]; notes?: string[] }
interface Chat { messages: Message[]; ready: boolean; answers: 'server' | 'computer' }

const STARTERS = ['What was decided lately, and who approved it?', 'What should I work on next?', 'Who is responsible for each product?'];

function Answer({ m }: { m: Message }) {
  if (m.state === 'thinking' || m.state === 'waiting') {
    return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />{m.state === 'waiting' ? 'Waiting for OneCrew OS on your computer to answer' : 'Reading what you have access to'}</p>;
  }
  if (m.state === 'failed') return <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{m.answer}</p>;
  return (
    <div className="grid gap-2">
      <Markdown text={m.answer ?? ''} />
      {m.sources?.length ? <ul aria-label="Where this comes from" className="flex flex-wrap gap-1.5">{m.sources.map((s) => <li key={s} className="flex max-w-full items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"><FileText className="size-3 shrink-0" aria-hidden /><span className="truncate" title={s}>{s}</span></li>)}</ul> : null}
      {m.notes?.map((n) => <p key={n} className="text-xs text-warning">Not read: {n}</p>)}
    </div>
  );
}

export function ChatPanel({ full, setFull, onClose }: { full: boolean; setFull: (f: boolean) => void; onClose: () => void }) {
  const chat = useApi<Chat>('chat');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const messages = chat.data?.messages ?? [];
  const last = messages.at(-1);
  const pending = last?.state === 'thinking' || last?.state === 'waiting';
  const { reload } = chat;

  useEffect(() => { if (!pending) return; const t = setInterval(reload, 1500); return () => clearInterval(t); }, [pending, reload]);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [messages.length, last?.state]);

  const ask = async (question: string) => {
    if (!question.trim() || busy || pending) return;
    setBusy(true);
    try { await act('chat-ask', { question }); setText(''); reload(); } catch (e) { toast.error('Not sent', { description: (e as Error).message }); } finally { setBusy(false); }
  };

  return (
    <SidePanel label="Chat" icon={MessageCircle} title="Ask about your company" about="Answered only from records, documents and code you have access to. Only you see your questions." widthKey="onecrew.chat.width" start={420} full={full} setFull={setFull} onClose={onClose}>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
          {chat.error ? <p role="alert" className="text-sm text-destructive">{chat.error}</p> : null}
          {chat.data && !chat.data.ready ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">No coding agent is connected to answer. <Link to="/agents" className="font-medium underline" onClick={onClose}>Connect one</Link></p> : null}
          {chat.data && chat.data.ready && onHost && chat.data.answers === 'computer' ? <p className="rounded-lg bg-info/10 px-3 py-2 text-sm text-info">This server has no agent of its own, so your computer answers. Keep OneCrew OS open there, connected to this server.</p> : null}
          {chat.data && !messages.length ? <div className="grid gap-2"><p className="text-sm text-muted-foreground">Try one of these:</p>{STARTERS.map((s) => <Button key={s} variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" disabled={!chat.data?.ready || busy} onClick={() => void ask(s)}>{s}</Button>)}</div> : null}
          {messages.map((m) => <article key={m.id} className="grid gap-2"><p className="ml-8 justify-self-end whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{m.question}</p><Answer m={m} /></article>)}
          <div ref={end} />
        </div>
        <form className="grid gap-2 border-t px-5 py-4" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
          <Textarea autoFocus aria-label="Your question" rows={2} value={text} placeholder="Ask a question…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(text); } }} />
          <div className="flex items-center justify-between">
            <Button type="button" variant="ghost" size="sm" disabled={!messages.length || pending} onClick={() => { void act('chat-clear', {}).then(reload, (e: Error) => toast.error('Not cleared', { description: e.message })); }}><Trash2 />Clear</Button>
            <Button type="submit" size="sm" disabled={!text.trim() || busy || pending || chat.data?.ready === false}><Send />Ask</Button>
          </div>
        </form>
    </SidePanel>
  );
}
