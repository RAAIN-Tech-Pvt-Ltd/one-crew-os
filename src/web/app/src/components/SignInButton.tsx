// Signs a coding agent or GitHub in on a company server from the browser: the program's own sign-in runs there and is
// drawn here, so nobody logs in to the server. onecrew never sees the password or the code.
import { lazy, Suspense, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';

const TerminalScreen = lazy(() => import('./TerminalScreen.tsx').then((m) => ({ default: m.TerminalScreen })));

export function SignInButton({ what, name, again, onDone }: { what: string; name: string; again?: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('Starting…');
  const [ended, setEnded] = useState(false);
  const close = () => { setOpen(false); onDone(); };
  return (
    <>
      <Button variant={again ? 'outline' : 'default'} size="sm" onClick={() => { setEnded(false); setStatus('Starting…'); setOpen(true); }}><KeyRound />{again ? 'Sign in again' : 'Sign in'}<span className="sr-only"> to {name}</span></Button>
      {open ? (
        <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
          <DialogContent className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>Sign in to {name}</DialogTitle>
              <DialogDescription>This is {name}'s own sign-in, running on the server. Open the address it shows in this browser, approve, and paste the code here if it asks for one.</DialogDescription>
            </DialogHeader>
            <div className="flex h-80 flex-col rounded-lg bg-[#0b0f14] p-2"><Suspense fallback={null}><TerminalScreen what={what} onStatus={setStatus} onEnded={() => setEnded(true)} /></Suspense></div>
            <DialogFooter>
              <p role="status" className="mr-auto self-center text-sm text-muted-foreground">{ended && /^The terminal ended/.test(status) ? 'The sign-in ended. Close this to see whether it worked.' : status}</p>
              <Button onClick={close}>{ended ? 'Close' : 'Cancel'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
