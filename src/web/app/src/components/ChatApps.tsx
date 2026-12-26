// Teams, Discord, WhatsApp and Telegram for the company, and who each person is in them. Each window says what to copy
// from the service's own page, in order; the server tries it there before it keeps anything.
import { useEffect, useState, type ReactNode } from 'react';
import { Download, ExternalLink, Link2, MessagesSquare, Phone, Send, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import { act, can, useApi } from '../api.ts';
import { Loader, Notice, perform } from './app.tsx';
import { Away, CopyLine, Covers, Service } from './CompanyConnections.tsx';
import { FormAction, type FormField } from './forms.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';

type App = 'teams' | 'discord' | 'whatsapp' | 'telegram';
interface State { app: App; name: string; connected: boolean; as?: string; link?: string; answers: boolean; note?: string; paste?: { address: string; word: string } }
interface Data { apps: State[]; origin?: string; teamsApp?: string; connected: string[]; people: { id: string; contact: Record<string, string> }[] }

const secret = (name: string, label: string, placeholder?: string): FormField => ({ name, label, kind: 'password', required: true, ...(placeholder ? { placeholder } : {}) });
const HOW: Record<App, { icon: typeof Link2; about: string; intro: string; steps: (origin?: string) => ReactNode[]; fields: FormField[] }> = {
  discord: {
    icon: MessagesSquare, about: 'Messages to people in your Discord server, and their answers.', intro: 'A bot of your company\'s own. You copy one token, once, and the rest is set for you.',
    steps: () => [
      <>Open the <Away href="https://discord.com/developers/applications">Discord Developer Portal</Away>, press New Application and name it OneCrew OS.</>,
      <>Open Bot in the menu, press Reset Token and copy the token into the field below.</>,
    ], fields: [secret('token', 'Bot token')],
  },
  telegram: {
    icon: Send, about: 'Messages to people, and their answers.', intro: 'A bot of your company\'s own. You copy one token, once, and the rest is set for you.',
    steps: () => [
      <>In Telegram, open <Away href="https://t.me/BotFather">@BotFather</Away>, send /newbot and choose a name.</>,
      <>Copy the token it answers with into the field below.</>,
    ], fields: [secret('token', 'Bot token', '123456789:...')],
  },
  whatsapp: {
    icon: Phone, about: 'Messages to people who wrote to your company\'s number in the last day, and their answers.', intro: 'Meta wants your company to have an app and a number of its own. The number to send from is found for you.',
    steps: () => [
      <>Open <Away href="https://developers.facebook.com/apps">Meta for Developers</Away>, make an app for your business and add WhatsApp to it. Add your number on its API Setup page.</>,
      <>Under App settings, Basic, copy the App ID and the App secret.</>,
      <>In <Away href="https://business.facebook.com/settings/system-users">Business settings, System users</Away>, add a system user, give it the app and the WhatsApp account, and generate a token that never expires with whatsapp_business_messaging and whatsapp_business_management.</>,
    ],
    fields: [{ name: 'appId', label: 'App ID', required: true }, secret('appSecret', 'App secret'), secret('token', 'Access token'), { name: 'number', label: 'Number to send from', placeholder: '+977 980 000 0000', hint: 'Only when the account has several' }, { name: 'account', label: 'WhatsApp Business Account ID', hint: 'Only when Meta does not say which account the token is for' }],
  },
  teams: {
    icon: Users, about: 'Messages to people, and their answers.', intro: 'Microsoft wants your company to register a bot. A Microsoft 365 administrator does this once.',
    steps: (origin) => [
      <>In the <Away href="https://portal.azure.com/#create/Microsoft.AzureBot">Azure portal</Away>, make an Azure Bot. Choose Single Tenant, the free F0 price and Create new Microsoft App ID.</>,
      <>Open the bot, then Configuration.{origin ? <> Set the Messaging endpoint to this address and press Apply:<CopyLine text={`${origin}/hooks/teams`} /></> : null} Copy the Microsoft App ID and the App Tenant ID.</>,
      <>Press Manage Password there, then New client secret, and copy its Value.</>,
      <>Back in the bot, open Channels and add Microsoft Teams.</>,
    ],
    fields: [{ name: 'appId', label: 'Microsoft App ID', required: true }, { name: 'tenantId', label: 'App Tenant ID', required: true }, secret('secret', 'Client secret value')],
  },
};
const WHERE: Record<string, { label: string; hint: string; placeholder: string }> = {
  slack: { label: 'Slack member ID', hint: 'In Slack: their profile, the three dots, Copy member ID', placeholder: 'U012AB3CD' },
  teams: { label: 'Teams user ID', hint: 'In Microsoft Entra: Users, the person, Object ID', placeholder: '00000000-0000-0000-0000-000000000000' },
  discord: { label: 'Discord user ID', hint: 'In Discord: turn on Developer Mode under Advanced, then right-click the person, Copy User ID', placeholder: '123456789012345678' },
  whatsapp: { label: 'WhatsApp number', hint: 'With the country code', placeholder: '+9779800000000' },
  telegram: { label: 'Telegram user ID', hint: 'A number, not the username. They also send the bot one message first', placeholder: '123456789' },
};
const NAMES: Record<string, string> = { slack: 'Slack', teams: 'Teams', discord: 'Discord', whatsapp: 'WhatsApp', telegram: 'Telegram' };

function AppRow({ a, d, reload }: { a: State; d: Data; reload: () => void }) {
  const how = HOW[a.app];
  return (
    <Service icon={how.icon} name={a.name} good={a.connected} state={a.connected ? 'Connected' : 'Not connected'}
      about={a.connected ? <>As {a.as ?? 'your company\'s app'}. {a.paste ? <>To get answers back, open your app at Meta, WhatsApp, Configuration, and set this callback URL and verify token, then subscribe to messages:<CopyLine text={a.paste.address} /><CopyLine text={a.paste.word} /></> : a.answers ? 'Answers come back to the Inbox.' : 'Messages go out; answers do not come back here.'} {a.note}</> : how.about}>
      {a.connected && a.app === 'discord' && a.link ? <Button size="sm" asChild><a href={a.link} target="_blank" rel="noreferrer"><ExternalLink />Add to your server<span className="sr-only"> (opens another site)</span></a></Button> : null}
      {a.connected && a.app === 'telegram' && a.link ? <Button size="sm" variant="outline" asChild><a href={a.link} target="_blank" rel="noreferrer"><ExternalLink />Open the bot<span className="sr-only"> (opens another site)</span></a></Button> : null}
      {a.connected && a.app === 'teams' && d.teamsApp ? <Button size="sm" asChild><a href={`data:application/zip;base64,${d.teamsApp}`} download="onecrew-teams-app.zip"><Download />Teams app</a></Button> : null}
      {a.connected ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('chat-app-test', { app: a.app }))}><Send />Test<span className="sr-only"> {a.name}</span></Button> : null}
      <FormAction action="chat-app-connect" extra={{ app: a.app }} confirm label={a.connected ? 'Change' : 'Connect'} size="sm" variant={a.connected ? 'ghost' : 'default'} icon={Link2} title={`Connect ${a.name}`} submit="Connect" onDone={reload}
        description={how.intro} steps={how.steps(d.origin)} fields={how.fields} />
      {a.connected ? <Button size="sm" variant="ghost" onClick={() => void perform(() => act('chat-app-remove', { app: a.app, confirm: true }), reload)}>Disconnect<span className="sr-only"> {a.name}</span></Button> : null}
    </Service>
  );
}

interface Links { apps: { app: App; name: string; linked: boolean }[] }
/** Each person says who they are in a chat app by writing to the bot from their own account, so nobody looks up an id. */
export function MyChatApps({ onLinked }: { onLinked?: () => void }) {
  const data = useApi<Links>('chat-links'), [sent, setSent] = useState<{ app: App; said: string; code: string; url?: string }>();
  const apps = data.data?.apps ?? [], waiting = sent !== undefined && !apps.find((a) => a.app === sent.app)?.linked;
  const { reload } = data;
  useEffect(() => { if (!waiting) return; const t = setInterval(reload, 3000), end = setTimeout(() => setSent(undefined), 15 * 60_000); return () => { clearInterval(t); clearTimeout(end); }; }, [waiting, reload]);
  const done = sent !== undefined && !waiting ? sent.app : undefined;
  useEffect(() => { if (!done) return; setSent(undefined); toast.success('You are linked'); onLinked?.(); }, [done, onLinked]);
  if (!can('chat-link') || !apps.length) return null;
  const link = async (app: App) => { try { setSent({ app, ...(await act<{ said: string; code: string; url?: string }>('chat-link', { app })) }); } catch (e) { toast.error('Not linked', { description: (e as Error).message }); } };
  return (
    <Card>
      <CardHeader><CardTitle>You in chat apps</CardTitle><CardDescription>Link your own account, so messages reach you there and your answers count as yours.</CardDescription></CardHeader>
      <CardContent className="pt-3"><ul className="divide-y rounded-lg border">{apps.map((a) => <li key={a.app} className="grid gap-2 px-3 py-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-2"><p className="min-w-0 flex-1 font-medium">{a.name}</p><Badge variant={a.linked ? 'success' : 'secondary'}>{a.linked ? 'Linked' : 'Not linked'}</Badge>
          <Button size="sm" variant={a.linked ? 'ghost' : 'default'} onClick={() => void link(a.app)}><Link2 />{a.linked ? 'Link again' : 'Link me'}<span className="sr-only"> in {a.name}</span></Button></div>
        {sent?.app === a.app ? <div role="status" className="grid gap-2 text-muted-foreground"><p>{sent.said} The code works once, for 15 minutes.</p>
          {sent.url ? <div><Button size="sm" asChild><a href={sent.url} target="_blank" rel="noreferrer"><ExternalLink />Open {a.name}<span className="sr-only"> (opens another site)</span></a></Button></div> : null}<CopyLine text={sent.code} /></div> : null}
      </li>)}</ul></CardContent>
    </Card>
  );
}

/** `part`: the apps themselves, or who each person is there. */
export function ChatApps({ part, first }: { part: 'apps' | 'people'; /** A row before the others. */ first?: ReactNode }) {
  const data = useApi<Data>('chat-apps');
  if (!can('chat-app-connect')) return null;
  return (
    <Loader loaded={data}>{(d) => part === 'apps' ? <Card>
        <CardHeader><CardTitle>Chat apps</CardTitle><CardDescription>Where OneCrew OS writes to your people. Each window says what to copy, and tries it before it is kept.</CardDescription></CardHeader>
        <CardContent className="grid gap-3 pt-3"><Covers id="chat-apps" />
          <ul className="divide-y rounded-lg border">{first}{d.apps.map((a) => <AppRow key={a.app} a={a} d={d} reload={data.reload} />)}</ul>
          {d.apps.some((a) => a.app === 'teams' && a.connected) && d.teamsApp ? <Notice tone="info">Teams: download the Teams app above, then in Teams open Apps, Manage your apps, Upload an app. It reaches the people it is installed for.</Notice> : null}
          {d.origin ? null : <Notice tone="info">On this computer messages go out. Answers come back through a company server.</Notice>}
        </CardContent>
      </Card>
      : d.connected.length && d.people.length ? <Card>
        <CardHeader><CardTitle>People in chat apps</CardTitle><CardDescription>Who each person is there. They link themselves with Link me under Yours; here you can also set it for them.</CardDescription></CardHeader>
        <CardContent className="pt-3"><ul className="divide-y rounded-lg border">{d.people.map((p) => {
          const known = d.connected.filter((c) => p.contact[c]);
          return <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"><p className="min-w-0 flex-1 break-words font-medium">{p.id}</p>
            {known.length ? known.map((c) => <Badge key={c} variant="success">{NAMES[c] ?? c}</Badge>) : <Badge variant="secondary">Not known yet</Badge>}
            <FormAction action="people-contact" extra={{ id: p.id }} label={known.length ? 'Change' : 'Add'} size="sm" variant="ghost" icon={UserPlus} title={`${p.id} in chat apps`} submit="Save" onDone={data.reload}
              fields={d.connected.flatMap((c) => { const w = WHERE[c]; return w ? [{ name: c, value: p.contact[c] ?? '', ...w }] : []; })} /></li>;
        })}</ul></CardContent>
      </Card> : <Notice tone="info">Connect a chat app first; then each person can be linked here.</Notice>}</Loader>
  );
}
