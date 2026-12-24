// A company server nobody has set up yet: the code it printed, then the company, its owner and the GitHub sign-in app.
import { useState } from 'react';
import { ExternalLink, LoaderCircle, ServerCog } from 'lucide-react';
import { act, type HostInfo } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Field, Input } from '../components/ui/input.tsx';
import { SignInButton } from '../components/SignInButton.tsx';

type Values = Record<string, string>;

function Form({ action, fields, submit, onDone }: { action: string; fields: { name: string; label: string; hint?: string; type?: string; optional?: boolean; placeholder?: string }[]; submit: string; onDone: () => void }) {
  const [v, setV] = useState<Values>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = fields.every((f) => f.optional || v[f.name]?.trim());
  const send = async () => { setBusy(true); setError(''); try { await act(action, v); onDone(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void send(); }}>
      {fields.map((f) => <Field key={f.name} label={f.optional ? `${f.label} (optional)` : f.label} htmlFor={`first-${f.name}`} {...(f.hint ? { hint: f.hint } : {})}><Input id={`first-${f.name}`} type={f.type ?? 'text'} value={v[f.name] ?? ''} placeholder={f.placeholder} autoComplete="off" onChange={(e) => setV({ ...v, [f.name]: e.target.value })} /></Field>)}
      {error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
      <Button type="submit" className="justify-self-start" disabled={!ready || busy}>{busy ? <LoaderCircle className="animate-spin" /> : null}{submit}</Button>
    </form>
  );
}

export function FirstSetup({ host, reload }: { host: HostInfo; reload: () => void }) {
  const [own, setOwn] = useState(false);
  const callback = location.origin;
  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto grid max-w-xl gap-5 px-4 py-10">
        <header className="flex items-start gap-3"><div className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><ServerCog className="size-5" aria-hidden /></div><div><h1 className="text-2xl font-semibold tracking-tight">Set up your company's OneCrew OS</h1><p className="mt-1 text-muted-foreground">Once, for everyone. People then sign in here with GitHub.</p></div></header>
        {!host.unlocked ? (
          <Card><CardHeader><CardTitle>Setup code</CardTitle><CardDescription>The server printed it when it started. It is also in host/setup-code in its data folder.</CardDescription></CardHeader>
            <CardContent className="pt-3"><Form action="host-unlock" submit="Continue" onDone={reload} fields={[{ name: 'code', label: 'Setup code', placeholder: 'XXXX-XXXX-XXXX-XXXX' }]} /></CardContent></Card>
        ) : <>
          {host.owner ? null : <Card><CardHeader><CardTitle>Do you have a company repository already?</CardTitle><CardDescription>If your company's records are in a GitHub repository, such as acme/acme-os, start from it. Otherwise skip this.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 pt-3">
              {own ? <>
                <div className="flex flex-wrap items-center gap-2 text-sm">GitHub, for this server<Badge variant={host.github ? 'success' : 'warning'}>{host.github ? 'Signed in' : 'Not signed in'}</Badge><SignInButton what="server-github" name="GitHub" again={host.github === true} onDone={reload} /></div>
                <Form action="host-adopt" submit="Start from it" onDone={reload} fields={[{ name: 'repo', label: 'Repository', placeholder: 'acme/acme-os' }]} />
              </> : <Button variant="outline" className="justify-self-start" onClick={() => setOwn(true)}>Start from our repository</Button>}
            </CardContent></Card>}
          <Card><CardHeader><CardTitle>{host.owner ? 'GitHub sign-in' : 'The company and its owner'}</CardTitle><CardDescription>People sign in through a GitHub OAuth app that belongs to your company. Register one with this address as both the homepage and the callback, turn on device flow, and copy its client id. Its secret is not needed.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 pt-3">
              <div className="flex flex-wrap items-center gap-3 text-sm"><code className="rounded-md border bg-muted/50 px-2 py-1 font-mono text-xs">{callback}</code><a className="inline-flex items-center gap-1 font-medium text-primary underline" href="https://github.com/settings/applications/new" target="_blank" rel="noreferrer">Register the app<ExternalLink className="size-3.5" aria-hidden /></a></div>
              <Form action="host-first-run" submit="Set up the server" onDone={() => { location.href = '/'; }} fields={[
                ...(host.owner ? [] : [
                  { name: 'company', label: 'Company name' },
                  { name: 'login', label: "The owner's GitHub username", hint: 'They have the last word on people and decisions' },
                  { name: 'email', label: "The owner's email address", type: 'email' },
                  { name: 'id', label: 'Short id', hint: 'How they are named in records. Empty uses the GitHub username', optional: true },
                ]),
                { name: 'clientId', label: 'Client id of the GitHub app' },
              ]} />
            </CardContent></Card>
        </>}
      </div>
    </main>
  );
}
