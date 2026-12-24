// One agent session: start it, read its conversation as it goes, and carry it on.
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Play, Send, Square } from 'lucide-react';
import { act, get, useApi } from '../api.ts';
import { navigate } from '../router.ts';
import { Button } from '../components/ui/button.tsx';
import { Dialog, DialogTitle, SheetContent } from '../components/ui/dialog.tsx';
import { Textarea } from '../components/ui/input.tsx';
import { FormAction } from '../components/forms.tsx';
import { Notice, perform } from '../components/app.tsx';

interface Accounts { found?: { id: string; name: string }[]; accounts: { id: string; name: string; signedOut: boolean }[]; chosen?: string }
interface Log { id: string; title: string; provider: string; account: string; running: boolean; asks: 'tool' | 'hand-over' | null; lines: string[] }

export function StartSession({ variant = 'outline', onStarted }: { variant?: 'default' | 'outline'; onStarted: (id: string) => void }) {
  const { data, reload } = useApi<Accounts>('agent-accounts');
  if (!data) return <Button variant={variant} disabled><Play />Start a session</Button>;
  if (!data.accounts.length && data.found?.length) {
    return <FormAction action="account-use" label="Connect an agent" variant={variant} title="Connect an agent" submit="Connect" onDone={reload} description="These are signed in on this computer. OneCrew uses the one you choose, with its own sign-in, and stores no password or key."
      fields={[{ name: 'provider', label: 'Agent', kind: 'select', required: true, options: data.found.map((f) => ({ value: f.id, label: f.name })) }]} />;
  }
  if (!data.accounts.length) return <Button variant={variant} onClick={() => navigate('/setup')}>Connect an agent</Button>;
  return <FormAction action="session-start" label="Start a session" variant={variant} icon={Play} title="Start a session" submit="Start" onDone={(r) => { if (r.id) onStarted(r.id); }}
    description="The agent works in this workspace, with its rules and checks. You can carry it on here or in the terminal."
    fields={[
      { name: 'account', label: 'Agent', kind: 'select', required: true, options: data.accounts.map((a) => ({ value: a.id, label: `${a.name}${a.signedOut ? ' (not signed in)' : ''}` })), ...(data.chosen ? { value: data.chosen } : {}) },
      { name: 'request', label: 'What to do', kind: 'area', required: true },
    ]} />;
}

export function SessionSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [log, setLog] = useState<Log>();
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const again = () => setTick((t) => t + 1);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let wait = 6000;
      try {
        const l = await get<Log>(`session-log?id=${encodeURIComponent(id)}`);
        if (!live) return;
        setLog(l);
        setError('');
        if (l.running) wait = 1500;
      } catch (e) { if (!live) return; setError((e as Error).message); }
      timer = setTimeout(() => void read(), wait);
    };
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [id, tick]);
  const count = log?.lines.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }); }, [count]);
  const say = async (request: string) => {
    setBusy(true);
    if (await perform(() => act('session-say', { id, request }), again)) setText('');
    setBusy(false);
  };
  const answer = (
    <>
      {log?.asks === 'hand-over' ? <div className="flex flex-wrap items-center gap-2 text-sm">It offers to hand this task to another agent.
        <Button size="sm" disabled={busy} onClick={() => void say('yes')}>Hand it over</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void say('no')}>Keep it here</Button></div> : null}
      <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) void say(text); }}>
        <Textarea aria-label="Your message" placeholder="What next?" value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" className="ml-auto" disabled={busy || !log || !text.trim()}><Send />Send</Button>
      </form>
    </>
  );
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent aria-describedby={undefined} className="max-w-2xl">
        <div className="pr-6"><DialogTitle className="text-lg font-semibold">{log?.title && log.title !== 'new session' ? log.title : `Session ${id}`}</DialogTitle><p className="text-sm text-muted-foreground">{log ? `${log.provider} · ${log.account}` : 'Reading'}</p></div>
        {error ? <Notice>{error}</Notice> : null}
        <div role="log" aria-label="Conversation" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto rounded-lg border bg-card p-4">
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{log ? log.lines.join('\n').trim() || 'Nothing said yet.' : ''}</pre><div ref={end} />
        </div>
        {log?.running ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Working
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => void perform(async () => { await act('stop', { names: [`agent:${id}`], confirm: true }); return { said: 'Stopped' }; }, again)}><Square />Stop</Button></div>
          : log?.asks === 'tool' ? <Notice>It asks to use a tool. Close this and allow or deny it at the top of the page.</Notice> : answer}
      </SheetContent>
    </Dialog>
  );
}
