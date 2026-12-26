// GitHub, Google Drive and Slack for the whole company: one button each. The button leads to the service's own page, the
// person allows it there, and the service sends them back here. What only they can do first is in the window, in order.
import { DRIVE_FILES, SERVICES } from '../../../../core/documents/covered.ts';
import { useState, type ReactNode } from 'react';
import { Copy, FolderGit2, HardDrive, Link2, LoaderCircle, MessageSquare, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { act, can } from '../api.ts';
import { Notice, perform } from './app.tsx';
import { FormAction } from './forms.tsx';
import { SignInButton } from './SignInButton.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';

export interface Connect {
  github: { owner: string; app: string; installed: boolean; problem?: string } | null;
  google: { clientId: string | null; back: string };
  slack: { clientId: string | null; make: string; team?: string; by?: string };
}
export interface Drive { account?: string; folders: number; of: number }
interface Leave { said?: string; url?: string; post?: Record<string, string> }

/** Goes to the page the server named. GitHub takes the description of a new app only as a form. */
export function leave(r: Leave): void {
  if (!r.url) return;
  if (!r.post) { window.location.assign(r.url); return; }
  const f = document.createElement('form');
  f.method = 'post';
  f.action = r.url;
  for (const [name, value] of Object.entries(r.post)) { const i = document.createElement('input'); i.type = 'hidden'; i.name = name; i.value = value; f.append(i); }
  document.body.append(f);
  f.submit();
}

/** Connects with what is already known: one press, and the service's page opens. */
export function ConnectButton({ action = 'connect-start', kind, name, again, label }: { action?: string; kind?: string; name: string; again?: boolean; label?: string }) {
  const [busy, setBusy] = useState(false);
  if (!can(action)) return null;
  const go = async () => {
    setBusy(true);
    try { leave(await act<Leave>(action, { ...(kind ? { kind, confirm: true } : {}) })); } catch (e) { toast.error('Not connected', { description: (e as Error).message }); setBusy(false); }
  };
  return <Button size="sm" variant={again ? 'outline' : 'default'} disabled={busy} onClick={() => void go()}>{busy ? <LoaderCircle className="animate-spin" /> : <Link2 />}{label ?? (again ? 'Connect again' : 'Connect')}<span className="sr-only"> {name}</span></Button>;
}

export const Away = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}<span className="sr-only"> (opens another site)</span></a>;
export function CopyLine({ text }: { text: string }) {
  return <span className="mt-1 flex items-center gap-2 rounded-lg border bg-muted/50 px-2 py-1"><code className="min-w-0 flex-1 break-all font-mono text-xs">{text}</code><Button type="button" size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(text).then(() => toast.success('Copied'), () => toast.error('Copy it by hand')); }}><Copy />Copy</Button></span>;
}
const CLOUD = 'https://console.cloud.google.com';
const googleSteps = (back: string): ReactNode[] => [
  <><Away href={`${CLOUD}/projectcreate`}>Make a Google Cloud project</Away>, named onecrew for example, and select it at the top of the page.</>,
  <>Open the <Away href={`${CLOUD}/apis/library/drive.googleapis.com`}>Google Drive API</Away> and press Enable.</>,
  <>Open <Away href={`${CLOUD}/auth/overview`}>Google Auth Platform</Away> and press Get started. Audience depends on the Google account that will own the folders:<ul className="mt-1 list-disc space-y-1 pl-5"><li>A company address in Google Workspace, such as you@acme.com: choose <strong>Internal</strong>.</li><li>A gmail.com address: choose <strong>External</strong>, then add that address under Test users. Internal always refuses it, with "Error 403: org_internal".</li></ul></>,
  <>Open <Away href={`${CLOUD}/auth/clients`}>Clients</Away>, Create client, Web application. Under Authorized redirect URIs add this address:<CopyLine text={back} /></>,
  <>Copy the client ID and the client secret into the fields below. Leave the folder empty unless you already have one for the company.</>,
  <>Press Sign in with Google and choose that same Google account. It can differ from the one you use for onecrew. With External, Google warns that the app is not verified: it is your own, so continue.</>,
];
const slackSteps = (make: string): ReactNode[] => [
  <><Away href={make}>Make the Slack app</Away>. Everything is filled in: choose your workspace, then Next and Create.</>,
  <>On the page that opens, Basic Information, copy the Client ID and the Client Secret into the fields below.</>,
];
/** In the order a person meets them, with what usually stops them said where it happens. */
const KEY_STEPS = [
  <><Away href={`${CLOUD}/projectcreate`}>Make a Google Cloud project</Away> and enable the <Away href={`${CLOUD}/apis/library/drive.googleapis.com`}>Google Drive API</Away> in it.</>,
  <>Open <Away href={`${CLOUD}/iam-admin/serviceaccounts`}>Service accounts</Away> and press Create service account. Give it no role. Copy its email, which ends in .iam.gserviceaccount.com.</>,
  <>Open that account, then Keys, Add key, Create new key, JSON. A file is downloaded. If Google says key creation is disabled, close this and use Connect instead.</>,
  <>In <Away href="https://drive.google.com">Google Drive</Away>, make a folder for company files in a Shared drive and give that email edit access.</>,
  <>Open the downloaded file in a text editor, copy all of it, and paste it below with the folder's address. Delete the file once this is connected.</>,
];

const HOW = { read: 'Read', name: 'Name only', no: 'Not read' } as const;
/** What a connection reads, writes and never does, said where it is connected. */
export function Covers({ id }: { id: string }) {
  const s = SERVICES.find((x) => x.id === id)!;
  return (
    <details className="col-span-full rounded-md border bg-muted/30 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">What {s.name} is used for<span className="sr-only"> by OneCrew OS</span></summary>
      <dl className="mt-2 grid gap-x-3 gap-y-1.5 text-muted-foreground @2xl:grid-cols-[6rem_1fr] [&_dt]:font-medium [&_dt]:text-foreground">
        <dt>Reads</dt><dd>{s.reads}</dd><dt>Writes</dt><dd>{s.writes}</dd><dt>Never</dt><dd>{s.never}</dd><dt>Who sees it</dt><dd>{s.who}</dd>
      </dl>
      {id === 'drive' ? <ul aria-label="Kinds of files" className="mt-3 divide-y border-t">{DRIVE_FILES.map((f) => <li key={f.what} className="grid gap-x-3 gap-y-0.5 py-1.5 @2xl:grid-cols-[14rem_5.5rem_1fr]"><span className="font-medium">{f.what}</span><span className={f.how === 'read' ? 'text-success' : 'text-warning'}>{HOW[f.how]}</span><span className="text-muted-foreground">{f.detail}</span></li>)}</ul> : null}
    </details>
  );
}

export const Service = ({ icon: Icon, name, about, state, good, covers, children }: { /** The connection whose uses are listed under it. */ covers?: string; icon: typeof Link2; name: string; about: ReactNode; state: string; good: boolean; children: ReactNode }) => (
  <li className="grid gap-3 px-3 py-4 text-sm @2xl:grid-cols-[1fr_auto] @2xl:items-center">
    <div className="flex min-w-0 gap-3"><Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /><div className="min-w-0"><p className="flex flex-wrap items-center gap-2 font-medium">{name}<Badge variant={good ? 'success' : 'warning'}>{state}</Badge></p><p className="break-words text-xs text-muted-foreground">{about}</p></div></div>
    <div className="flex flex-wrap gap-2 @2xl:justify-end">{children}</div>
    {covers ? <Covers id={covers} /> : null}
  </li>
);

const removal = (reload: () => void) => (action: string, body: object = {}) => void perform(() => act(action, { ...body, confirm: true }), reload);
const gone = (r: unknown) => leave(r as Leave);

/** Slack signs in on its own page, unlike the other chat apps, and stands first in their list. */
export function SlackRow({ slack, reload }: { slack: Connect['slack']; reload: () => void }) {
  const remove = removal(reload);
  return (
      <Service covers="slack" icon={MessageSquare} name="Slack" good={slack.team !== undefined} state={slack.team ? 'Connected' : 'Not connected'} about={slack.team ? `${slack.team}, connected by ${slack.by}.` : 'Messages to people and channels, and what your channels say, for the assistants.'}>
        {slack.clientId ? <ConnectButton kind="slack" name="Slack" again={slack.team !== undefined} /> : null}
        <FormAction action="connect-start" extra={{ kind: 'slack' }} confirm label={slack.clientId ? 'Change' : 'Connect'} size="sm" variant={slack.clientId ? 'ghost' : 'default'} icon={Link2} title="Connect Slack" submit="Go to Slack" onDone={gone} steps={slackSteps(slack.make)}
          description="Slack wants your company to have an app of its own. It takes a minute, once."
          fields={[{ name: 'clientId', label: 'Client ID', required: true, value: slack.clientId ?? '', placeholder: '1234567890.1234567890' }, { name: 'clientSecret', label: 'Client secret', kind: 'password', required: !slack.clientId, ...(slack.clientId ? { hint: 'Empty keeps the one it has' } : {}) }]} />
        {slack.team ? <Button size="sm" variant="ghost" onClick={() => remove('connect-remove', { kind: 'slack' })}>Disconnect<span className="sr-only"> Slack</span></Button> : null}
      </Service>
  );
}

export function CompanyConnections({ c, drive, person, reload }: { c: Connect; drive: Drive; person: boolean; reload: () => void }) {
  const remove = removal(reload), { github, google } = c;
  return (
    <Card>
      <CardHeader><CardTitle>Work tools</CardTitle><CardDescription>Press Connect, allow it on the other page, and you come back here. Each is connected once, for everyone.</CardDescription></CardHeader>
      <CardContent className="grid gap-3 pt-3">
        <ul className="divide-y rounded-lg border">
          <Service covers="github" icon={FolderGit2} name="GitHub" good={github ? github.installed && !github.problem : person} state={github ? (github.problem ? 'Needs you' : github.installed ? 'Connected' : 'Not installed yet') : person ? 'A person\'s account' : 'Not connected'}
            about={github?.problem ?? (github ? `${github.owner}, through your company's own app ${github.app}.` : person ? 'The server works as the person who signed in, and stops when they leave. Connect the company\'s own app instead; until then all goes on as it is.' : 'Teams and invitations, the company\'s records, pull requests, issues and checks.')}>
            {github ? <>
              {github.problem || !github.installed ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('connect-check', {}), reload)}><RefreshCw />Check again</Button> : null}
              <ConnectButton kind="github" name="GitHub" again={github.installed} label={github.installed ? 'Change repositories' : 'Install'} />
              <Button size="sm" variant="ghost" onClick={() => remove('connect-remove', { kind: 'github' })}>Disconnect<span className="sr-only"> GitHub</span></Button>
            </> : <>
              <FormAction action="connect-start" extra={{ kind: 'github' }} confirm label="Connect" size="sm" variant="default" icon={Link2} title="Connect GitHub" submit="Go to GitHub" onDone={gone}
                description="GitHub shows an app made for your company. An owner of the organization presses Create, then Install and chooses the repositories."
                fields={[{ name: 'org', label: 'Your GitHub organization', required: true, placeholder: 'acme', hint: 'The name in github.com/<name>' }]} />
              <SignInButton quiet label="Use a person's account" what="server-github" name="GitHub with a person's account" again={person} onDone={reload} />
            </>}
          </Service>
          <Service covers="drive" icon={HardDrive} name="Google Drive" good={drive.account !== undefined} state={drive.account ? 'Connected' : 'Not connected'} about={drive.account ? `As ${drive.account}. ${drive.folders} of ${drive.of} folders are set up.` : 'The company\'s folders: knowledge, policies, legal, finance, HR and one for each department.'}>
            {google.clientId ? <ConnectButton kind="google" name="Google Drive" again={drive.account !== undefined} /> : null}
            <FormAction action="connect-start" extra={{ kind: 'google' }} confirm label={google.clientId ? 'Change' : 'Connect'} size="sm" variant={google.clientId ? 'ghost' : 'default'} icon={Link2} title="Connect Google Drive" submit="Sign in with Google" onDone={gone} steps={googleSteps(google.back)}
              description="Google wants your company to register once. After that, connecting is one press."
              fields={[{ name: 'clientId', label: 'Client ID', required: true, value: google.clientId ?? '', placeholder: '….apps.googleusercontent.com' }, { name: 'clientSecret', label: 'Client secret', kind: 'password', required: !google.clientId, ...(google.clientId ? { hint: 'Empty keeps the one it has' } : {}) }, { name: 'folder', label: 'Existing Drive folder', placeholder: 'https://drive.google.com/drive/folders/...', hint: 'Leave empty: a folder named OneCrew OS is made for you. To use your own, open it in Google Drive and copy the address from the browser\'s address bar' }]} />
            {drive.account ? <Button size="sm" variant="ghost" onClick={() => remove('server-drive-remove')}>Disconnect<span className="sr-only"> Google Drive</span></Button>
              : <FormAction action="server-drive" confirm label="Use a key file" size="sm" variant="ghost" icon={HardDrive} title="Connect Google Drive with a key file" submit="Connect" onDone={reload} steps={KEY_STEPS}
                description="For a company that wants a service account instead of a person's sign-in. The key is kept in this server's closed data folder, never in a repository."
                fields={[{ name: 'key', label: 'Everything in the key file', kind: 'area', required: true, placeholder: '{ "type": "service_account", ... }' }, { name: 'folder', label: 'The folder\'s address', required: true, placeholder: 'https://drive.google.com/drive/folders/...' }]} />}
          </Service>
        </ul>
        <Notice tone="info">Connecting changes nobody's access. Everyone the top folder is shared with can open what is inside it, HR, Finance and Legal too, so share it with the company owners only until an owner has approved the plan on the Access page, under Google Drive.</Notice>
      </CardContent>
    </Card>
  );
}
