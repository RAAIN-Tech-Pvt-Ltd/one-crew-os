// Where you are signed in to the company server, and the one press that signs you out everywhere else.
import { useState } from 'react';
import { Laptop, LogOut } from 'lucide-react';
import { act, useApi } from '../api.ts';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';
import { Confirm } from './Confirm.tsx';
import { Loader, perform } from './app.tsx';

interface SignIn { from: string; created: number; seen: number; here: boolean }
const day = (t: number): string => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function SignIns() {
  const data = useApi<{ signIns: SignIn[] }>('my-sign-ins');
  const [asking, setAsking] = useState(false);
  return <Loader loaded={data}>{(d) => (
    <Card><CardHeader><CardTitle>Where you are signed in</CardTitle><CardDescription>Your browsers, and your computers connected to this server. If one is not yours, sign out everywhere else.</CardDescription></CardHeader>
      <CardContent className="grid gap-4 pt-3">
        <ul className="grid divide-y">{d.signIns.map((s) => <li key={`${s.created}${s.from}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm"><Laptop className="size-4 text-muted-foreground" aria-hidden /><span className="font-medium">{s.from || 'Unknown address'}</span>{s.here ? <Badge variant="success">This one</Badge> : null}<span className="text-muted-foreground sm:ml-auto">Signed in {day(s.created)}, last used {day(s.seen)}</span></li>)}</ul>
        {d.signIns.some((s) => !s.here) ? <Button variant="outline" className="justify-self-start" onClick={() => setAsking(true)}><LogOut />Sign out everywhere else</Button> : null}
        {asking ? <Confirm title="Sign out everywhere else?" body="Every other browser and computer of yours has to sign in again. This one stays signed in." button="Sign out" onClose={() => setAsking(false)} onConfirm={() => perform(() => act('sign-out-others', { confirm: true }), data.reload)} /> : null}
      </CardContent></Card>
  )}</Loader>;
}
