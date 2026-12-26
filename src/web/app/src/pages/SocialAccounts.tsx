// The social accounts part of Connections: which accounts posts can go to, and signing in with the company's own app.
import { useEffect, useState } from 'react';
import { ExternalLink, Megaphone, Plus } from 'lucide-react';
import { act, onHost, useApi } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect } from '../components/ui/input.tsx';
import { EmptyState, Loader, Notice, perform } from '../components/app.tsx';

interface Row { id: string; label: string; state: string; ended: boolean; plans: number }
interface Data { accounts: Row[]; platforms: { platform: string; ready: boolean; missing?: string; redirect: string; register: string }[]; asksWho: boolean; going?: { account: string; url: string; returns: boolean; error?: string } }
export const PLATFORM_NAMES: Record<string, string> = { linkedin: 'LinkedIn', x: 'X', facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok' };

const Who = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <Field label="Your employee id" htmlFor="social-by" hint="me is the person GitHub says is signed in on this computer"><Input id="social-by" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" /></Field>;

function Connect({ data, account, onClose, onDone }: { data: Data; account?: string; onClose: () => void; onDone: () => void }) {
  const [platform, setPlatform] = useState(account?.split(':')[0] ?? data.platforms.find((p) => p.ready)?.platform ?? 'linkedin');
  const [name, setName] = useState(account?.split(':')[1] ?? '');
  const [page, setPage] = useState('');
  const [by, setBy] = useState('me');
  const [busy, setBusy] = useState(false);
  const at = data.platforms.find((p) => p.platform === platform);
  const missing = at !== undefined && !at.ready;
  const [app, setApp] = useState({ clientId: '', clientSecret: '' });
  const keep = async () => { setBusy(true); if (await perform(() => act('social-app', { platform, ...app, ...(data.asksWho ? { by } : {}) }), onDone)) setApp({ clientId: '', clientSecret: '' }); setBusy(false); };
  const go = async () => {
    setBusy(true);
    // The tab is opened by the press itself, or the browser would block it as a pop-up.
    const tab = window.open('', '_blank');
    const ok = await perform(async () => { const r = await act<{ url: string; said: string }>('social-connect', { account: `${platform}:${name.trim()}`, page, ...(data.asksWho ? { by } : {}) }); if (tab) { tab.opener = null; tab.location.href = r.url; } return r; }, onDone);
    if (ok) onClose(); else tab?.close();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>Connect an account</DialogTitle><DialogDescription>You sign in at the platform, through your company's own app there. The sign-in is kept in {onHost ? 'this server' : 'this computer'}'s secret store.</DialogDescription></DialogHeader>
        <div className="grid gap-4">
          <Field label="Platform" htmlFor="social-platform"><NativeSelect id="social-platform" value={platform} disabled={Boolean(account)} onChange={(e) => setPlatform(e.target.value)}>{data.platforms.map((p) => <option key={p.platform} value={p.platform}>{PLATFORM_NAMES[p.platform]}</option>)}</NativeSelect></Field>
          {missing ? <>
            <Notice tone="info"><p>{PLATFORM_NAMES[platform]} wants your company to register an app of its own, once.</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5"><li>Register it at {at.register}.</li><li>Give it this return address: <code className="break-all select-all">{at.redirect}</code></li><li>Copy its client ID and secret here.</li></ol></Notice>
            <Field label="Client ID" htmlFor="social-client"><Input id="social-client" value={app.clientId} onChange={(e) => setApp({ ...app, clientId: e.target.value })} autoComplete="off" /></Field>
            <Field label="Client secret" htmlFor="social-secret" hint={platform === 'x' ? 'Empty when X gave none. It is kept in the secret store, never in a repository.' : 'Kept in the secret store, never in a repository.'}><Input id="social-secret" type="password" value={app.clientSecret} onChange={(e) => setApp({ ...app, clientSecret: e.target.value })} autoComplete="off" /></Field>
            {data.asksWho ? <Who value={by} onChange={setBy} /> : null}
          </> : <>
            <Field label="Your name for it" htmlFor="social-name" hint="Lower-case letters and digits, such as acme"><Input id="social-name" value={name} disabled={Boolean(account)} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
            {['linkedin', 'facebook', 'instagram'].includes(platform) ? <Field label="Page, when you manage several" htmlFor="social-page"><Input id="social-page" value={page} onChange={(e) => setPage(e.target.value)} autoComplete="off" placeholder="Its name or number" /></Field> : null}
            {data.asksWho ? <Who value={by} onChange={setBy} /> : null}
          </>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>{missing ? <Button disabled={busy || !app.clientId.trim()} onClick={() => void keep()}>Save and go on</Button> : <Button disabled={busy || !name.trim()} onClick={() => void go()}><ExternalLink />Sign in</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Disconnect({ row, asksWho, onClose, onDone }: { row: Row; asksWho: boolean; onClose: () => void; onDone: () => void }) {
  const [by, setBy] = useState('me');
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>Disconnect {row.label}?</DialogTitle><DialogDescription>{row.plans ? `${row.plans} ${row.plans === 1 ? 'plan posts' : 'plans post'} there and will wait until it is connected again.` : 'No plan posts there.'} What is already published stays.</DialogDescription></DialogHeader>
        {asksWho ? <Who value={by} onChange={setBy} /> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant="destructive" onClick={async () => { if (await perform(() => act('social-disconnect', { account: row.id, confirm: true, ...(asksWho ? { by } : {}) }), onDone)) onClose(); }}>Disconnect</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Going({ going, onDone }: { going: NonNullable<Data['going']>; onDone: () => void }) {
  const [address, setAddress] = useState('');
  // The person signs in in another tab, so this one looks for the result until there is one.
  useEffect(() => { if (going.error || !going.returns) return; const t = setInterval(onDone, 2000); return () => clearInterval(t); }, [going, onDone]);
  if (going.error) return <Notice>{going.account} is not connected: {going.error}</Notice>;
  return (
    <Card className="mb-4"><CardHeader><CardTitle>Waiting for your sign-in to {going.account}</CardTitle><CardDescription>{going.returns ? 'Allow it on the page that opened. This page shows the account when you are done.' : 'Allow it on the page that opened, then paste the address it ended on here, also when that page did not load.'}</CardDescription></CardHeader>
      <CardContent className="grid gap-3 pt-3">
        <a className="text-sm underline underline-offset-4" href={going.url} target="_blank" rel="noreferrer">Open the sign-in page again</a>
        {going.returns ? null : <form className="grid items-end gap-3 sm:grid-cols-[1fr_auto]" onSubmit={(e) => { e.preventDefault(); void perform(() => act('social-finish', { address }), onDone); }}><Field label="The address it ended on" htmlFor="social-address"><Input id="social-address" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" /></Field><Button type="submit" disabled={!address.trim()}>Finish</Button></form>}
      </CardContent></Card>
  );
}

export function SocialAccounts() {
  const data = useApi<Data>('social-accounts');
  const [open, setOpen] = useState<{ connect?: string | true; drop?: Row } | null>(null);
  // The platform sent the browser back here, with what came of it.
  const [back] = useState(() => new URLSearchParams(location.search));
  const said = back.get('connected') ?? back.get('problem');
  return (
    <section aria-labelledby="social-accounts" className="mt-8">
      {said ? <Notice tone={back.has('connected') ? 'info' : 'warning'}>{said}</Notice> : null}
      <div className="mb-4 flex items-center justify-between gap-3"><h2 id="social-accounts" className="text-lg font-semibold">Social accounts</h2><Button size="sm" disabled={!data.data} onClick={() => setOpen({ connect: true })}><Plus />Connect an account</Button></div>
      <Loader loaded={data}>{(d) => <>
        {d.going ? <Going going={d.going} onDone={data.reload} /> : null}
        {d.accounts.length ? <ul aria-label="Social accounts" className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">{d.accounts.map((a) => (
          <li key={a.id}><Card className="flex h-full flex-col">
            <CardHeader><CardTitle>{a.label}</CardTitle><CardDescription>{PLATFORM_NAMES[a.id.split(':')[0]!]}, {a.id}</CardDescription></CardHeader>
            <CardContent className="pt-3 text-sm text-muted-foreground"><Badge variant={a.ended ? 'destructive' : 'success'}>{a.ended ? 'Signed out' : 'Connected'}</Badge><p className="mt-2">{a.state}</p></CardContent>
            <CardFooter className="mt-auto gap-2"><Button size="sm" variant={a.ended ? 'default' : 'outline'} onClick={() => setOpen({ connect: a.id })}>Sign in again</Button><Button size="sm" variant="ghost" onClick={() => setOpen({ drop: a })}>Disconnect</Button></CardFooter>
          </Card></li>))}</ul> : <Card><EmptyState icon={Megaphone} title="No social account is connected">Connect the company's pages and channels, and approved posts are published there.</EmptyState></Card>}
        {open?.connect ? <Connect data={d} {...(typeof open.connect === 'string' ? { account: open.connect } : {})} onClose={() => setOpen(null)} onDone={data.reload} /> : null}
        {open?.drop ? <Disconnect row={open.drop} asksWho={d.asksWho} onClose={() => setOpen(null)} onDone={data.reload} /> : null}
      </>}</Loader>
    </section>
  );
}
