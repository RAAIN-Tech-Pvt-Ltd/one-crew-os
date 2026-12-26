// The company server. On a person's own computer: the connection to it and what answers the chat. On the server itself:
// how to connect a computer, the person's own unattended jobs, and for owners and administrators the server's settings.
import { useEffect, type ReactNode } from 'react';
import { Copy, FolderGit2, Laptop, Link2, MessageCircle, Pause, Play, Plus, RefreshCw, Server as ServerIcon, SlidersHorizontal, Timer, Trash2, Unplug, UserPlus, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { navigate } from '../router.ts';
import { act, useApi, via, when } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Loader, Notice, openCompany, PageHeader, perform } from '../components/app.tsx';
import { FormAction } from '../components/forms.tsx';
import { CompanyConnections, ConnectButton, type Connect, type Drive } from '../components/CompanyConnections.tsx';
import { SignInButton } from '../components/SignInButton.tsx';

interface ChatAgent { account?: string; model?: string; effort?: string; accounts: { id: string; provider: string; label: string }[] }
interface Computer { mode: 'computer'; connection: { address?: string; signedIn: boolean; waiting?: string; problem?: string }; allows: 'off' | 'tests' | 'all'; chat: ChatAgent }
interface Job { id: string; at: string; repo: string; agent: string; mode: string; paused: boolean; prompt: string; lastRun?: number }
interface Mine { allowed: boolean; why?: string; github: boolean; githubApp?: boolean; agents: { id: string; connected: boolean }[]; jobs: Job[]; running: boolean }
export interface Hosted {
  mode: 'server'; address: string; company: string; you: string; manages: boolean; access: string[]; mine: Mine;
  signIns?: { github: boolean; installed: boolean; chat: { id: string; signedIn: boolean }[] }; chat?: ChatAgent; drive?: Drive; connect?: Connect; note?: { ok: boolean; text: string } | null; origin?: string; sync?: { at: number; problem?: string } | null;
  repos?: { repo: string; at?: number; problem?: string }[]; noJobs?: string | null; allowed?: string[]; employees?: string[];
}
const ALLOWS = { off: 'Off. Tests and releases are started on this computer only.', tests: 'You can start tests and the steps before production from the server.', all: 'You can start every step from the server, production too.' };
const AGENT_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex' };

const Box = ({ icon: Icon, title, about, action, children }: { icon: typeof ServerIcon; title: string; about: string; action?: ReactNode; children?: ReactNode }) => (
  <Card>
    <CardHeader className={children ? undefined : 'pb-5'}><div className="flex flex-wrap items-start gap-3"><Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /><div className="min-w-48 flex-1"><CardTitle>{title}</CardTitle><CardDescription>{about}</CardDescription></div>{action}</div></CardHeader>
    {children ? <CardContent className="grid gap-3 pt-3">{children}</CardContent> : null}
  </Card>
);
const Row = ({ name, note, children }: { name: ReactNode; note?: ReactNode; children?: ReactNode }) => (
  <li className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"><div className="min-w-0 flex-1"><p className="break-words font-medium">{name}</p>{note ? <p className="break-words text-xs text-muted-foreground">{note}</p> : null}</div>{children}</li>
);
const Rows = ({ children }: { children: ReactNode }) => <ul className="divide-y rounded-lg border">{children}</ul>;
const SignedIn = ({ yes }: { yes: boolean }) => <Badge variant={yes ? 'success' : 'warning'}>{yes ? 'Signed in' : 'Not signed in'}</Badge>;

function Command({ text }: { text: string }) {
  return <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-xs">{text}</code><Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(text).then(() => toast.success('Copied')); }}><Copy />Copy</Button></div>;
}

function ChooseAgent({ chat, onDone }: { chat: ChatAgent; onDone: () => void }) {
  return <FormAction action="server-chat-agent" label="Account, model and thinking" icon={SlidersHorizontal} title="What answers the chat" submit="Save" onDone={onDone} fields={[
    { name: 'account', label: 'Account', kind: 'select', value: chat.account ?? '', options: [{ value: '', label: 'Whichever has room' }, ...chat.accounts.map((a) => ({ value: a.id, label: `${a.label} (${a.provider})` }))] },
    { name: 'model', label: 'Model', value: chat.model ?? '', placeholder: 'sonnet, opus, haiku or a full model name', hint: 'Empty uses the size a question needs', when: (v) => v.account !== '' },
    { name: 'effort', label: 'Thinking', kind: 'select', value: chat.effort ?? '', options: [{ value: '', label: 'As the model decides' }, { value: 'low', label: 'Low: quickest' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High: most careful' }] },
  ]} />;
}
const using = (c: ChatAgent): string => (c.account ? [c.account, c.model ?? 'the usual model', c.effort ? `${c.effort} thinking` : ''].filter(Boolean).join(', ') : c.accounts.length ? 'Whichever connected account has room' : 'No account can answer yet');

function OnComputer({ d, reload }: { d: Computer; reload: () => void }) {
  const c = d.connection;
  useEffect(() => { if (!c.waiting) return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [c.waiting, reload]);
  const connect = <FormAction action="server-connect" label={c.address ? 'Sign in again' : 'Connect'} icon={Link2} variant="default" title="Connect to your company's server" submit="Connect" onDone={reload}
    description="You sign in with GitHub. Your code, projects and coding agents stay on this computer." fields={[{ name: 'url', label: 'Address', required: true, value: c.address ?? '', placeholder: 'https://crew.example.com' }]} />;
  return (
    <div className="grid gap-4">
      <Box icon={ServerIcon} title={c.address ? c.address.replace('https://', '') : 'Not connected'} about={c.address ? (c.signedIn ? 'This computer is connected. While OneCrew OS runs here, your Claude Code answers your chat questions if the server has no agent.' : 'Your sign-in ended. It lasts 8 hours.') : 'If your company runs OneCrew OS on a server, connect this computer to it.'}
        action={<div className="flex flex-wrap gap-2">{c.signedIn || c.waiting ? null : connect}{c.signedIn ? <Button onClick={() => openCompany(true, '/inbox')}>Show its pages here</Button> : null}{c.address ? <><Button variant="outline" onClick={() => window.open(c.address, '_blank', 'noreferrer')}>Open in the browser</Button><Button variant="ghost" onClick={() => void perform(() => act('server-disconnect', { confirm: true }), reload)}><Unplug />Disconnect</Button></> : null}</div>}>
        {c.waiting ? <Notice tone="info">{c.waiting}</Notice> : null}
        {c.problem ? <Notice>{c.problem}</Notice> : null}
      </Box>
      {c.address ? <Box icon={Workflow} title="Tests and releases from the server" about={ALLOWS[d.allows]} action={<FormAction action="server-runs" confirm label="Change" icon={SlidersHorizontal} title="What may be started here from the server" submit="Save" onDone={reload}
        description="Only you can start it, signed in on the server. The commands are the ones in your repository; the server cannot change them." fields={[{ name: 'allows', label: 'Allow', kind: 'select', value: d.allows, options: [{ value: 'off', label: 'Nothing' }, { value: 'tests', label: 'Tests, and steps before production' }, { value: 'all', label: 'Every step, production too' }] }]} />} /> : null}
      <Box icon={MessageCircle} title="Chat on this computer" about={using(d.chat)} action={<ChooseAgent chat={d.chat} onDone={reload} />} />
    </div>
  );
}

export function MyAgents({ d, reload }: { d: Hosted; reload: () => void }) {
  const m = d.mine;
  return (
    <Box icon={Workflow} title="Your sign-ins on this server" about="They are kept under an account of yours here, billed to you, and nobody else's work uses them.">
      {d.note ? <Notice tone={d.note.ok ? 'info' : 'warning'}>{d.note.text}</Notice> : null}
      {m.allowed ? <Rows>
        <Row name="GitHub" note="To copy repositories and open pull requests as you"><SignedIn yes={m.github} />{m.githubApp ? <ConnectButton action="connect-mine" name="GitHub" again={m.github} /> : <SignInButton what="my-github" name="GitHub" again={m.github} onDone={reload} />}</Row>
        {m.agents.map((a) => <Row key={a.id} name={AGENT_NAMES[a.id] ?? a.id} note="Your own account"><SignedIn yes={a.connected} /><SignInButton what={`my-${a.id}`} name={AGENT_NAMES[a.id] ?? a.id} again={a.connected} onDone={reload} /></Row>)}
      </Rows> : <Notice tone="info">{m.why}</Notice>}
    </Box>
  );
}

export function MyJobs({ d, reload }: { d: Hosted; reload: () => void }) {
  const m = d.mine, about = 'Your own agent works on them at the times you set, on a fresh copy of the repository, also while your computer is off.';
  if (!m.allowed) return <Box icon={Timer} title="Your own jobs on this server" about={about}><Notice tone="info">{m.why}</Notice></Box>;
  const agents = m.agents.filter((a) => a.connected), ready = m.github && agents.length > 0 && d.access.length > 0;
  return (
    <Box icon={Timer} title="Your own jobs on this server" about={about} action={ready ? <FormAction action="job-add" confirm label="Add a job" title="Add a job" submit="Add the job" variant="default" onDone={reload}
      description="Your agent does this by itself at the times you give, on a fresh copy of the repository." fields={[
        { name: 'id', label: 'Name', required: true, placeholder: 'nightly-tests' },
        { name: 'prompt', label: 'What it does', kind: 'area', required: true, placeholder: 'Run the tests, find why any fail and fix them' },
        { name: 'repo', label: 'Repository', kind: 'select', options: d.access },
        { name: 'at', label: 'When', required: true, value: 'daily 02:00', hint: 'hourly, every 6h, daily 02:00, weekdays 09:00, weekly mon 08:00 or monthly 1 03:00, in the server\'s time' },
        { name: 'agent', label: 'Agent', kind: 'select', options: agents.map((a) => ({ value: a.id, label: AGENT_NAMES[a.id] ?? a.id })) },
        { name: 'mode', label: 'What it leaves', kind: 'select', options: [{ value: 'propose', label: 'A draft pull request' }, { value: 'report', label: 'A report, no changes' }] },
        { name: 'budget', label: 'Most to spend on one run, in US dollars', required: true, value: '2' },
      ]} /> : undefined}>
      {!ready ? <div className="grid justify-items-start gap-2 text-sm text-muted-foreground"><p>{d.access.length ? 'Sign in to GitHub and one agent to add a job.' : 'Your GitHub teams give you no repository yet, so there is nothing to run a job on.'}</p>{d.access.length ? <Button size="sm" onClick={() => navigate('/agents')}>Sign in on the Agents page</Button> : null}</div> : !m.jobs.length ? <p className="text-sm text-muted-foreground">No job yet.</p> : null}
      {m.jobs.length ? <Rows>{m.jobs.map((j) => (
        <Row key={j.id} name={j.id} note={<>{j.at} on {j.repo} with {AGENT_NAMES[j.agent] ?? j.agent}, {j.lastRun ? `last ran ${when(j.lastRun)}` : 'not run yet'}<br />{j.prompt}</>}>
          {j.paused ? <Badge>Paused</Badge> : null}
          <Button size="sm" variant="outline" onClick={() => void perform(() => act('job-change', { id: j.id, what: 'run' }), reload)}><Play />Run now</Button>
          <Button size="sm" variant="ghost" onClick={() => void perform(() => act('job-change', { id: j.id, what: j.paused ? 'resume' : 'pause' }), reload)}>{j.paused ? <Play /> : <Pause />}{j.paused ? 'Resume' : 'Pause'}</Button>
          <Button size="sm" variant="ghost" aria-label={`Remove ${j.id}`} onClick={() => void perform(() => act('job-change', { id: j.id, what: 'remove' }), reload)}><Trash2 /></Button>
        </Row>))}</Rows> : null}
      {m.jobs.length ? <div><FormAction action="job-history" label="What they did" icon={Timer} size="sm" title="What your jobs did" submit="Show" fields={[]} /></div> : null}
    </Box>
  );
}

/** GitHub, Google Drive, Slack and the agent that answers the chat: on the Connections page and here, as one. */
export function ServerConnections({ d, reload }: { d: Hosted; reload: () => void }) {
  const s = d.signIns, chatIn = s?.chat.some((c) => c.signedIn) ?? false;
  if (!d.manages || !s || !d.chat) return null;
  return (
    <>
      {via ? <Notice tone="info">GitHub, Google Drive and Slack are connected on the server's own page, because their sites send you back there. <a className="font-medium text-primary underline" href={`${via}/app/server`} target="_blank" rel="noreferrer">Open {new URL(via).host}<span className="sr-only"> (opens in a new tab)</span></a></Notice> : null}
      {d.connect && d.drive ? <CompanyConnections c={d.connect} drive={d.drive} person={s.github} reload={reload} /> : null}
      <Box icon={MessageCircle} title="Chat agent" about={chatIn ? using(d.chat) : 'With no agent here, each question is answered by the asker\'s own computer while OneCrew OS runs on it.'} action={d.chat.accounts.length ? <ChooseAgent chat={d.chat} onDone={reload} /> : undefined}>
        {!s.installed ? <Notice>Claude Code is not installed on this server.</Notice> : <Rows>
          {s.chat.length ? s.chat.map((c) => <Row key={c.id} name={`Claude Code (${c.id})`} note="Answers everyone's questions, with its tools off"><SignedIn yes={c.signedIn} />{c.id === 'chat' ? <SignInButton what="server-chat" name="Claude Code" again={c.signedIn} onDone={reload} /> : null}<Button size="sm" variant="ghost" aria-label={`Remove ${c.id}`} onClick={() => void perform(() => act('server-chat-remove', { id: c.id, confirm: true }), reload)}><Trash2 /></Button></Row>)
            : <Row name="Claude Code" note="Answers everyone's questions, with its tools off"><SignInButton what="server-chat" name="Claude Code" onDone={reload} /></Row>}
        </Rows>}
      </Box>
    </>
  );
}

function OnServer({ d, reload }: { d: Hosted; reload: () => void }) {
  const s = d.signIns;
  return (
    <div className="grid gap-4">
      {d.note ? <Notice tone={d.note.ok ? 'info' : 'warning'}>{d.note.text}</Notice> : null}
      {d.manages && s && d.chat ? <>
        <ServerConnections d={d} reload={reload} />
        <Box icon={FolderGit2} title="Company repository and copies" about="The company's records are kept in git here. The chat answers from the copies, each person only from repositories their teams have." action={<Button variant="outline" onClick={() => void perform(() => act('server-sync', {}), reload)}><RefreshCw />Bring up to date</Button>}>
          <Rows>
            <Row name={d.origin ? d.origin.replace(/^https:\/\/github\.com\/|\.git$/g, '') : 'The company repository is only on this server'} note={d.sync?.problem ?? (d.sync ? `Checked ${when(d.sync.at)}` : 'Company repository')}>{d.sync?.problem ? <Badge variant="warning">Not sent</Badge> : null}{d.origin ? null : <FormAction action="server-origin" confirm label="Connect it to GitHub" size="sm" icon={Link2} title="Connect the company repository" submit="Connect" onDone={reload} description="An empty private repository, or the one these records came from." fields={[{ name: 'repo', label: 'Repository', required: true, placeholder: 'acme/acme-os' }]} />}</Row>
            {d.repos?.map((r) => <Row key={r.repo} name={r.repo} note={r.problem ?? (r.at ? `Copied ${when(r.at)}` : undefined)}><Button size="sm" variant="ghost" aria-label={`Remove ${r.repo}`} onClick={() => void perform(() => act('server-repo-remove', { repo: r.repo, confirm: true }), reload)}><Trash2 /></Button></Row>)}
          </Rows>
          <div><FormAction action="server-repo-add" label="Add a repository to answer from" size="sm" icon={Plus} title="Add a repository" submit="Add" onDone={reload} fields={[{ name: 'repo', label: 'Repository', required: true, placeholder: 'acme/shop' }]} /></div>
        </Box>
        <Box icon={UserPlus} title="Who may run their own jobs here" about="Each person gets an account of their own on the server. They sign in their own agent, and no one else's jobs or sign-ins are open to it.">
          {d.noJobs ? <Notice tone="info">{d.noJobs}</Notice> : <>
            {d.allowed?.length ? <Rows>{d.allowed.map((id) => <Row key={id} name={id}><Button size="sm" variant="ghost" onClick={() => void perform(() => act('server-member', { id, on: false, confirm: true }), reload)}>Stop</Button></Row>)}</Rows> : <p className="text-sm text-muted-foreground">Nobody yet.</p>}
            <div><FormAction action="server-member" confirm extra={{ on: true }} label="Allow a person" size="sm" icon={UserPlus} title="Allow a person to run jobs here" submit="Allow" onDone={reload} fields={[{ name: 'id', label: 'Person', kind: 'select', options: (d.employees ?? []).filter((e) => !d.allowed?.includes(e)) }]} /></div>
          </>}
        </Box>
      </> : null}
      {via ? null : <Box icon={Laptop} title="Connect your computer (optional)" about="Running projects and coding agents happens on your own computer. Everything else works here. To add yours, install OneCrew OS there, then connect it from its Company server page or with this command."><Command text={`onecrew host connect ${d.address}`} /></Box>}
    </div>
  );
}

export function ServerPage() {
  const data = useApi<Computer | Hosted>('server');
  const d = data.data;
  return (
    <>
      <PageHeader icon={ServerIcon} title="Server" description={d?.mode === 'server' ? `${d.company || 'Your company'} on ${new URL(d.address).host}. You are signed in as ${d.you}.` : 'One OneCrew OS for everyone in the company, on a server of your own.'} />
      <Loader loaded={data}>{(x) => (x.mode === 'server' ? <OnServer d={x} reload={data.reload} /> : <OnComputer d={x} reload={data.reload} />)}</Loader>
    </>
  );
}
