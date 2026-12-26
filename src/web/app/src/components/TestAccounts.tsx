// The accounts a test signs in with: which there are, what is missing, and a form to set them. No value ever comes back here.
import { useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { act, can } from '../api.ts';
import { Confirm } from './Confirm.tsx';
import { perform } from './app.tsx';
import { FormAction } from './forms.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Card } from './ui/card.tsx';

export interface TestAccount { project: string; on?: string; who: string; fields: { field: string; variable: string; from?: 'environment' | 'here' }[] }
const WORDS: Record<string, string> = { email: 'email', username: 'user name', password: 'password', authenticator: 'authenticator' };
const HERE = 'This computer';

function SetAccount({ projects, environments, account, onDone }: { projects: string[]; environments: string[]; account?: TestAccount; onDone: () => void }) {
  const had = (f: string): boolean => account?.fields.some((x) => x.field === f && x.from) === true, keep = (f: string): string => (had(f) ? 'Kept as it is when left empty' : '');
  return <FormAction action="qa-account-set" label={account ? 'Set' : 'Add a test account'} icon={KeyRound} size="sm" title={account ? `The test account ${account.who}` : 'Add a test account'} submit="Keep" onDone={onDone}
    {...(account ? { extra: { project: account.project, who: account.who, on: account.on ?? '' } } : projects.length === 1 ? { extra: { project: projects[0]! } } : {})}
    description="Use an account made for tests, never a person's own. The values stay in this computer's secret store. The agent that carries out a test sees only their names."
    fields={[
      ...(account ? [] : [
        { name: 'who', label: 'What cases call it', required: true, placeholder: 'user', hint: 'One word, such as user or admin.' },
        ...(projects.length > 1 ? [{ name: 'project', label: 'Project', kind: 'select' as const, required: true, options: projects }] : []),
        ...(environments.length ? [{ name: 'on', label: 'Where it is for', kind: 'select' as const, options: [{ value: '', label: HERE }, ...environments.map((e) => ({ value: e, label: e }))] }] : []),
      ]),
      { name: 'login', label: 'Email or user name', placeholder: keep('email') || keep('username') },
      { name: 'password', label: 'Password', kind: 'password', placeholder: keep('password') },
      { name: 'authenticator', label: 'Authenticator setup key', kind: 'password', placeholder: keep('authenticator'), hint: 'Only when the app asks for a code: the long text shown beside the QR code. A test types the code of that moment.' },
    ]} />;
}

export function TestAccounts({ list, projects, environments, onDone }: { list: TestAccount[]; projects: string[]; environments: string[]; onDone: () => void }) {
  const [gone, setGone] = useState<TestAccount>();
  if (!can('qa-account-set') || !projects.length) return null;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-4"><div className="mr-auto min-w-0"><h2 className="font-medium">Test accounts</h2><p className="text-sm text-muted-foreground">{list.length ? 'What the cases sign in with.' : 'Cases that sign in need an account made for tests.'}</p></div>
        <SetAccount projects={projects} environments={environments} onDone={onDone} /></div>
      {list.length ? <ul className="divide-y border-t" aria-label="Test accounts">{list.map((a) => (
        <li key={`${a.project}/${a.on ?? ''}/${a.who}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-4">
          <span className="font-medium">{a.who}</span><span className="text-sm text-muted-foreground">{projects.length > 1 ? `${a.project}, ` : ''}{a.on ?? HERE.toLowerCase()}</span>
          <span className="flex flex-wrap gap-1.5 sm:ml-auto">{a.fields.map((f) => <Badge key={f.field} variant={f.from ? 'success' : 'warning'} title={f.from === 'environment' ? `From ${f.variable} in the environment` : undefined}>{WORDS[f.field] ?? f.field}{f.from ? '' : ' missing'}</Badge>)}</span>
          <SetAccount projects={projects} environments={environments} account={a} onDone={onDone} />
          <Button size="sm" variant="ghost" aria-label={`Remove ${a.who}${a.on ? ` on ${a.on}` : ''}`} onClick={() => setGone(a)}><Trash2 /></Button>
        </li>))}</ul> : null}
      {gone ? <Confirm title={`Remove ${gone.who}?`} body={gone.on ? `Its values for ${gone.on} are forgotten on this computer.` : 'Its values are forgotten on this computer, and cases that sign in with it cannot run.'} button="Remove" destructive onClose={() => setGone(undefined)}
        onConfirm={() => perform(() => act('qa-account-remove', { project: gone.project, who: gone.who, on: gone.on ?? '', confirm: true }), onDone)} /> : null}
    </Card>
  );
}
