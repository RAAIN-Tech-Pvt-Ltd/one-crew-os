// The company server. On a person's own computer: the connection to it and what answers the chat. On the server itself:
// how to connect a computer, the person's own unattended jobs, and for owners and administrators the server's settings.
import { useEffect } from 'react';
import { Bot, Copy, FolderGit2, KeyRound, Laptop, Link2, MessageCircle, Pause, Play, Plus, RefreshCw, Server as ServerIcon, SlidersHorizontal, Timer, Trash2, Unplug, UserPlus, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { navigate } from '../router.ts';
import { act, useApi, via, when } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Loader, Notice, openCompany, PageHeader, perform } from '../components/app.tsx';
import { FormAction, type Values } from '../components/forms.tsx';
import { AGENT_NAMES, agentFields, placeFields, ResultPlaces, type AgentAccount, type Models, type MySettings } from '../components/choices.tsx';
import { Box, Row, Rows } from '../components/box.tsx';
import { Link } from '../components/Link.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { ConnectButton, Covers, type Connect, type Drive } from '../components/CompanyConnections.tsx';
import { SignInButton } from '../components/SignInButton.tsx';

interface ChatAgent { account?: string; model?: string; effort?: string; accounts: AgentAccount[] }
interface Computer { mode: 'computer'; connection: { address?: string; signedIn: boolean; waiting?: string; problem?: string }; allows: 'off' | 'tests' | 'all'; chat: ChatAgent; models?: Models }
interface Job { id: string; at: string; repo: string; agent: string; model?: string; mode: string; paused: boolean; prompt: string; lastRun?: number }
interface Mine { allowed: boolean; why?: string; github: boolean; githubApp?: boolean; agents: { id: string; connected: boolean }[]; jobs: Job[]; running: boolean }
/** A pushed change to who may do what, which waits for the company owner. */
interface Held { commit: string; by: string[]; files: string[]; people: string[] }
export interface Hosted {
  mode: 'server'; address: string; company: string; you: string; manages: boolean; access: string[]; mine: Mine; connected?: { name: string; kind: 'work' | 'chat' | 'agent' }[]; models?: Models;
  signIns?: { github: boolean; installed: boolean; chat: { id: string; provider: string; signedIn: boolean }[]; agents: { provider: string; name: string; installed: boolean; why?: string; next: string }[] }; chat?: ChatAgent; drive?: Drive; connect?: Connect; note?: { ok: boolean; text: string } | null; origin?: string; sync?: { at: number; problem?: string; held?: Held } | null; mayRule?: boolean;
  repos?: { repo: string; at?: number; problem?: string }[]; noJobs?: string | null; allowed?: string[]; employees?: string[];
}
const ALLOWS = { off: 'Off. Tests and releases are started on this computer only.', tests: 'You can start tests and the steps before production from the server.', all: 'You can start every step from the server, production too.' };

const SignedIn = ({ yes }: { yes: boolean }) => <Badge variant={yes ? 'success' : 'warning'}>{yes ? 'Signed in' : 'Not signed in'}</Badge>;

function Command({ text }: { text: string }) {
  return <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-xs">{text}</code><Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(text).then(() => toast.success('Copied')); }}><Copy />Copy</Button></div>;
}

export function ChooseAgent({ chat, models, onDone }: { chat: ChatAgent; models?: Models | undefined; onDone: () => void }) {
  return <FormAction action="server-chat-agent" label="Account, model and thinking" icon={SlidersHorizontal} title="What answers the chat" submit="Save" onDone={onDone} fields={agentFields({ accounts: chat.accounts, models, now: chat, any: 'Whichever has room', effort: true })} />;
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
      <Box icon={MessageCircle} title="Chat on this computer" about={using(d.chat)} action={<ChooseAgent chat={d.chat} models={d.models} onDone={reload} />} />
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
      </Rows> : <JobsOff why={m.why} manages={d.manages} />}
    </Box>
  );
}

/** Why a person's own jobs are off here, and for someone who may change that, the way there. */
export const JobsOff = ({ why, manages }: { why?: string; manages: boolean }) => (
  <Notice tone="info"><span className="block">{why}</span>{manages ? <Button size="sm" variant="outline" className="mt-2" onClick={() => navigate('/server?tab=people')}>Choose who may run jobs</Button> : null}</Notice>
);

export function MyJobs({ d, reload }: { d: Hosted; reload: () => void }) {
  const settings = useApi<MySettings>('my-settings'), s = settings.data, m = d.mine, about = 'Your own agent works on them at the times you set, on a fresh copy of the repository, also while your computer is off.';
  if (!m.allowed) return <Box icon={Timer} title="Your own jobs on this server" about={about}><JobsOff why={m.why} manages={d.manages} /></Box>;
  const agents = m.agents.filter((a) => a.connected), ready = m.github && agents.length > 0 && d.access.length > 0;
  return (
    <Box icon={Timer} title="Your own jobs on this server" about={about} action={ready ? <FormAction action="job-add" extra={{ results: true }} confirm label="Add a job" title="Add a job" submit="Add the job" variant="default" onDone={reload}
      description="Your agent does this by itself at the times you give, on a fresh copy of the repository." fields={[
        { name: 'id', label: 'Name', required: true, placeholder: 'nightly-tests' },
        { name: 'prompt', label: 'What it does', kind: 'area', required: true, placeholder: 'Run the tests, find why any fail and fix them' },
        { name: 'repo', label: 'Repository', kind: 'select', options: d.access },
        { name: 'at', label: 'When', required: true, value: 'daily 02:00', hint: 'hourly, every 6h, daily 02:00, weekdays 09:00, weekly mon 08:00 or monthly 1 03:00, in the server\'s time' },
        ...agentFields({ accounts: agents.map((a) => ({ id: a.id, provider: a.id, label: '' })), models: d.models ?? s?.models, sizes: true }).map((f) => (f.name === 'account' ? { ...f, name: 'agent', label: 'Your account', options: agents.map((a) => ({ value: a.id, label: AGENT_NAMES[a.id] ?? a.id })) } : { ...f, options: (v: Values) => (f.options as (v: Values) => { value: string; label: string }[])({ ...v, account: v.agent! }) })),
        { name: 'mode', label: 'What it leaves', kind: 'select', options: [{ value: 'propose', label: 'A draft pull request' }, { value: 'report', label: 'A report, no changes' }] },
        { name: 'budget', label: 'Most to spend on one run, in US dollars', required: true, value: '2' },
        ...placeFields(s, { inbox: true, always: true }),
      ]} /> : undefined}>
      {!ready ? <div className="grid justify-items-start gap-2 text-sm text-muted-foreground"><p>{d.access.length ? 'Sign in to GitHub and one agent to add a job.' : 'Your GitHub teams give you no repository yet, so there is nothing to run a job on.'}</p>{d.access.length ? <Button size="sm" onClick={() => navigate('/connections')}>Sign in on the Connections page</Button> : null}</div> : !m.jobs.length ? <p className="text-sm text-muted-foreground">No job yet.</p> : null}
      {m.jobs.length ? <Rows>{m.jobs.map((j) => (
        <Row key={j.id} name={j.id} note={<>{j.at} on {j.repo} with {AGENT_NAMES[j.agent] ?? j.agent}{j.model ? ` (${j.model})` : ''}, {j.lastRun ? `last ran ${when(j.lastRun)}` : 'not run yet'}<br />Results go to {s?.results[`job:${j.id}`]?.said ?? 'your Inbox'}<br />{j.prompt}</>}>
          {j.paused ? <Badge>Paused</Badge> : null}
          <Button size="sm" variant="outline" onClick={() => void perform(() => act('job-change', { id: j.id, what: 'run' }), reload)}><Play />Run now</Button>
          <Button size="sm" variant="ghost" onClick={() => void perform(() => act('job-change', { id: j.id, what: j.paused ? 'resume' : 'pause' }), reload)}>{j.paused ? <Play /> : <Pause />}{j.paused ? 'Resume' : 'Pause'}</Button>
          <ResultPlaces of={`job:${j.id}`} name={j.id} s={s} onDone={settings.reload} />
          <Button size="sm" variant="ghost" aria-label={`Remove ${j.id}`} onClick={() => void perform(() => act('job-change', { id: j.id, what: 'remove' }), reload)}><Trash2 /></Button>
        </Row>))}</Rows> : null}
      {m.jobs.length ? <div><FormAction action="job-history" label="What they did" icon={Timer} size="sm" title="What your jobs did" submit="Show" fields={[]} /></div> : null}
    </Box>
  );
}

/** The company's own agent accounts: they answer the chat and work for the assistants. */
export function CompanyAgents({ d, reload }: { d: Hosted; reload: () => void }) {
  const s = d.signIns;
  if (!s || !d.chat) return null;
  return (
    <>
      <Box icon={Bot} title="The company's AI accounts" about="They answer everyone's chat and work for the assistants. Each gets only the text a question or an assistant needs, and can open nothing else on this server.">
        <Rows>
          {s.chat.map((c) => <Row key={c.id} name={`${AGENT_NAMES[c.provider] ?? c.provider} (${c.id})`} note="Billed to whoever signs it in"><SignedIn yes={c.signedIn} /><SignInButton what={`server-agent-${c.id}`} name={AGENT_NAMES[c.provider] ?? c.provider} again={c.signedIn} onDone={reload} /><Button size="sm" variant="ghost" aria-label={`Remove ${c.id}`} onClick={() => void perform(() => act('server-chat-remove', { id: c.id, confirm: true }), reload)}><Trash2 /></Button></Row>)}
          {s.agents.map((a) => <Row key={a.provider} name={s.chat.some((c) => c.provider === a.provider) ? `Another ${a.name} account` : a.name} note={a.why ?? (a.installed ? 'With a subscription; you sign in on its own page' : `${a.name} is not installed on this server`)}>{a.installed && !a.why ? <SignInButton what={`server-agent-${a.next}`} name={a.name} onDone={reload} /> : <Badge variant="secondary">Not available</Badge>}</Row>)}
          <Row name="Gemini and other agents" note="Use them in OneCrew OS on your own computer. This server runs only agents that OneCrew OS keeps away from what it holds, and these are not among them yet."><Badge variant="secondary">On your computer only</Badge></Row>
        </Rows>
        <Covers id="ai" />
      </Box>
      <Box icon={MessageCircle} title="What answers the chat" about={d.chat.accounts.length ? using(d.chat) : 'With no account here, each question is answered by the asker\'s own computer while OneCrew OS runs on it.'} action={d.chat.accounts.length ? <ChooseAgent chat={d.chat} models={d.models} onDone={reload} /> : undefined}><p className="text-xs text-muted-foreground">Each assistant can use another account and model: press Customize on its card under Assistants.</p></Box>
    </>
  );
}

export const FromHere = () => (via ? <Notice tone="info">GitHub, Google Drive and Slack are connected on the server's own page, because their sites send you back there. <a className="font-medium text-primary underline" href={`${via}/app/connections`} target="_blank" rel="noreferrer">Open {new URL(via).host}<span className="sr-only"> (opens in a new tab)</span></a></Notice> : null);

const KINDS = { work: 'Work tools', chat: 'Chat apps', agent: 'AI accounts of the company' } as const;
/** What the company is connected to. It is changed in one place, the Connections page. */
function Connected({ d }: { d: Hosted }) {
  const all = d.connected ?? [];
  return (
    <Box icon={Link2} title="Connected accounts" about="What this server is signed in to for the company." action={<Button variant="outline" onClick={() => navigate(d.manages ? '/connections?tab=company' : '/connections')}>{d.manages ? 'Manage connections' : 'Your connections'}</Button>}>
      <Rows>{(Object.keys(KINDS) as (keyof typeof KINDS)[]).map((k) => { const some = all.filter((c) => c.kind === k); return <Row key={k} name={KINDS[k]}>{some.length ? <span className="flex flex-wrap gap-1.5">{some.map((c) => <Badge key={c.name} variant="success">{c.name}</Badge>)}</span> : <Badge variant="secondary">None yet</Badge>}</Row>; })}</Rows>
    </Box>
  );
}

export function HeldChange({ held, mayRule, reload }: { held: Held; mayRule: boolean; reload: () => void }) {
  return (
    <Notice>
      <div className="grid gap-2">
        <p className="font-medium">Someone pushed a change to who may do what. It is not in force.</p>
        <p>The commits name {held.by.join(', ') || 'nobody'}. Anyone can write any name there, so ask them before you accept.</p>
        <ul className="list-disc pl-5">{(held.people.length ? held.people : held.files).map((x) => <li key={x} className="break-words">{x}</li>)}</ul>
        {held.people.length ? <p className="break-words text-xs">Files: {held.files.join(', ')}</p> : null}
        {mayRule ? <div className="flex flex-wrap gap-2">
          <FormAction action="server-held-refuse" confirm extra={{ commit: held.commit }} label="Refuse" size="sm" variant="default" title="Refuse this change?" submit="Refuse it" onDone={reload} description="The access records stay as they are, here and in the repository. Other work in the same push is taken in." fields={[]} />
          <FormAction action="server-held-accept" confirm extra={{ commit: held.commit }} label="Accept" size="sm" title="Accept this change?" submit="Accept it" onDone={reload} description="It comes into force for everyone at once." fields={[]} />
        </div> : <p>Only the company owner can accept or refuse it.</p>}
      </div>
    </Notice>
  );
}

function OnServer({ d, reload }: { d: Hosted; reload: () => void }) {
  const runs = d.manages && Boolean(d.signIns);
  return <PageTabs label="Parts of the server" tabs={[
    { id: 'overview', label: 'Overview', content: () => <>
      <Connected d={d} />
      {via ? null : <Box icon={Laptop} title="Connect your computer (optional)" about="Running projects and coding agents happens on your own computer. Everything else works here. To add yours, install OneCrew OS there, then connect it from its Company server page or with this command."><Command text={`onecrew host connect ${d.address}`} /></Box>}
    </> },
    { id: 'records', label: 'Records and copies', show: runs, content: () => (
        <Box icon={FolderGit2} title="Company repository and copies" about="The company's records are kept in git here. The chat answers from the copies, each person only from repositories their teams have." action={<Button variant="outline" onClick={() => void perform(() => act('server-sync', {}), reload)}><RefreshCw />Bring up to date</Button>}>
          {d.sync?.held ? <HeldChange held={d.sync.held} mayRule={d.mayRule === true} reload={reload} /> : null}
          <Rows>
            <Row name={d.origin ? d.origin.replace(/^https:\/\/github\.com\/|\.git$/g, '') : 'The company repository is only on this server'} note={d.sync?.problem ?? (d.sync ? `Checked ${when(d.sync.at)}` : 'Company repository')}>{d.sync?.problem ? <Badge variant="warning">Not sent</Badge> : null}{d.origin ? null : <FormAction action="server-origin" confirm label="Connect it to GitHub" size="sm" icon={Link2} title="Connect the company repository" submit="Connect" onDone={reload} description="An empty private repository, or the one these records came from." fields={[{ name: 'repo', label: 'Repository', required: true, placeholder: 'acme/acme-os' }]} />}</Row>
            {d.repos?.map((r) => <Row key={r.repo} name={r.repo} note={r.problem ?? (r.at ? `Copied ${when(r.at)}` : undefined)}><Button size="sm" variant="ghost" aria-label={`Remove ${r.repo}`} onClick={() => void perform(() => act('server-repo-remove', { repo: r.repo, confirm: true }), reload)}><Trash2 /></Button></Row>)}
          </Rows>
          <div><FormAction action="server-repo-add" label="Add a repository to answer from" size="sm" icon={Plus} title="Add a repository" submit="Add" onDone={reload} fields={[{ name: 'repo', label: 'Repository', required: true, placeholder: 'acme/shop' }]} /></div>
        </Box>
    ) },
    { id: 'access', label: 'Access', show: runs, content: () => <Box icon={KeyRound} title="Who can open what" about="Documents, repositories, the Drive and people who leave are on the Access page." action={<Button variant="outline" asChild><Link to="/access">Open Access</Link></Button>} /> },
    { id: 'people', label: 'People\'s jobs', show: runs, content: () => (
        <Box icon={UserPlus} title="Who may run their own jobs here" about="Each person gets an account of their own on the server. They sign in their own agent, and no one else's jobs or sign-ins are open to it.">
          {d.noJobs ? <Notice tone="info">{d.noJobs}</Notice> : <>
            {d.allowed?.length ? <Rows>{d.allowed.map((id) => <Row key={id} name={id}><Button size="sm" variant="ghost" onClick={() => void perform(() => act('server-member', { id, on: false, confirm: true }), reload)}>Stop</Button></Row>)}</Rows> : <p className="text-sm text-muted-foreground">Nobody yet.</p>}
            <div><FormAction action="server-member" confirm extra={{ on: true }} label="Allow a person" size="sm" icon={UserPlus} title="Allow a person to run jobs here" submit="Allow" onDone={reload} fields={[{ name: 'id', label: 'Person', kind: 'select', options: (d.employees ?? []).filter((e) => !d.allowed?.includes(e)) }]} /></div>
          </>}
        </Box>
    ) },
  ]} />;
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
