// Signs GitHub or a coding agent in on a company server from the browser. The server runs the program's own sign-in and
// says what is next: a page to open, a code to type there, or a code to bring back. The password is never seen here.
import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Copy, ExternalLink, KeyRound, LoaderCircle, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { get, token } from '../api.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Field, Input } from './ui/input.tsx';

interface View { state: 'starting' | 'waiting' | 'checking' | 'done' | 'failed'; url?: string; code?: string; asksCode?: boolean; problem?: string }
const POLL_MS = 1500;

async function send(step: 'start' | 'code' | 'cancel', what: string, body: object = {}): Promise<View> {
  const r = await fetch(`/api/sign-in/${step}?for=${encodeURIComponent(what)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': await token() }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return (await r.json()) as View;
}

const Step = ({ n, title, children }: { n: number; title: string; children: React.ReactNode }) => (
  <li className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/12 text-xs font-semibold text-primary" aria-hidden>{n}</span><div className="grid min-w-0 flex-1 gap-2"><p className="font-medium">{title}</p>{children}</div></li>
);

function SignInDialog({ what, name, onClose }: { what: string; name: string; onClose: (signedIn: boolean) => void }) {
  const [view, setView] = useState<View>({ state: 'starting' });
  const [code, setCode] = useState('');
  const live = useRef(true);
  const take = (v: View) => { if (live.current) setView(v); };
  const lost = (e: Error) => take({ state: 'failed', problem: e.message });
  const start = () => { setCode(''); setView({ state: 'starting' }); void send('start', what).then(take, lost); };
  useEffect(() => { live.current = true; start(); return () => { live.current = false; }; }, [what]);
  const working = view.state === 'starting' || view.state === 'waiting' || view.state === 'checking';
  useEffect(() => {
    if (!working) return;
    // A read that fails is tried again: the sign-in goes on at the server while the connection comes back.
    const t = setInterval(() => { void get<View>(`sign-in/view?for=${encodeURIComponent(what)}`).then(take, () => undefined); }, POLL_MS);
    return () => clearInterval(t);
  }, [working, what]);
  const close = () => { if (working) void send('cancel', what).catch(() => undefined); onClose(view.state === 'done'); };
  const copy = () => { void navigator.clipboard.writeText(view.code!).then(() => toast.success('Code copied'), () => toast.error('Copy it by hand')); };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{view.state === 'done' ? `Signed in to ${name}` : `Sign in to ${name}`}</DialogTitle>
          <DialogDescription>{view.state === 'done' ? 'You can close this window.' : `You sign in on ${name}'s own page. OneCrew OS never sees your password.`}</DialogDescription>
        </DialogHeader>
        {view.state === 'done' ? <p className="flex items-center gap-2 text-sm font-medium text-success"><CircleCheck className="size-5" aria-hidden />{name} is connected on this server.</p> : null}
        {view.state === 'failed' ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{view.problem || 'The sign-in did not finish.'}</p> : null}
        {view.state === 'starting' ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Asking {name} for a sign-in…</p> : null}
        {(view.state === 'waiting' || view.state === 'checking') && view.url ? <>
          <ol className="grid gap-5 text-sm">
            {view.code ? <Step n={1} title="Copy this code"><div className="flex flex-wrap items-center gap-3"><code className="rounded-lg border bg-muted/50 px-4 py-2 font-mono text-xl tracking-widest" aria-label="Your code">{view.code}</code><Button variant="outline" size="sm" onClick={copy}><Copy />Copy</Button></div></Step> : null}
            <Step n={view.code ? 2 : 1} title={view.code ? `Open ${name}, enter the code and approve` : `Open ${name} and approve`}>
              <Button asChild className="justify-self-start"><a href={view.url} target="_blank" rel="noreferrer"><ExternalLink />Open {name}</a></Button>
              {what.endsWith('github') ? <p className="text-xs text-muted-foreground">GitHub names the place and address of this company server, because the server is what asks. That is expected.</p> : null}
            </Step>
            {view.asksCode ? <Step n={2} title="Paste the code the page gives you">
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void send('code', what, { code }).then(take, lost); }}>
                <div className="flex-1"><Field label="Code" htmlFor="sign-in-code"><Input id="sign-in-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} disabled={view.state === 'checking'} /></Field></div>
                <Button type="submit" disabled={!code.trim() || view.state === 'checking'}>Finish</Button>
              </form>
            </Step> : null}
          </ol>
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />{view.state === 'checking' ? 'Checking the code…' : view.asksCode ? 'Waiting for the code' : 'Waiting for your approval. This window changes by itself.'}</p>
        </> : null}
        <DialogFooter>
          {view.state === 'failed' ? <Button variant="outline" onClick={start}><RotateCcw />Try again</Button> : null}
          <Button variant={view.state === 'done' ? 'default' : 'ghost'} onClick={close}>{working ? 'Cancel' : 'Close'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SignInButton({ what, name, again, label, quiet, onDone }: { what: string; name: string; again?: boolean; label?: string; /** Beside a better way to connect. */ quiet?: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={quiet ? 'ghost' : again ? 'outline' : 'default'} size="sm" onClick={() => setOpen(true)}><KeyRound />{again ? 'Sign in again' : label ?? 'Sign in'}<span className="sr-only"> to {name}</span></Button>
      {open ? <SignInDialog what={what} name={name} onClose={() => { setOpen(false); onDone(); }} /> : null}
    </>
  );
}
