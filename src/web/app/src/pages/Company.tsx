// The company pages: People, Decisions, Briefings, Role assistants, Runs and spend, and Connections.
import { Fragment, useState } from 'react';
import { Activity, BookOpen, Bot, Check, CircleDollarSign, GitBranch, Play, Plug, RefreshCw, ScrollText, ShieldCheck, TriangleAlert, UserPlus, Users, X } from 'lucide-react';
import { act, can, onHost, useApi, when } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SheetContent } from '../components/ui/dialog.tsx';
import { Field, Input, Textarea } from '../components/ui/input.tsx';
import { Switch, Table, TBody, TD, TH, THead, TR, Tabs, TabsList, TabsTrigger } from '../components/ui/misc.tsx';
import { SignInButton } from '../components/SignInButton.tsx';
import { FormAction, byField, type FormField } from '../components/forms.tsx';
import { Listed } from '../components/list.tsx';
import { AddDepartment, Departments, MovePerson, type Department } from './Departments.tsx';
import { ServerConnections, type Hosted } from './Server.tsx';
import { SocialAccounts } from './SocialAccounts.tsx';
import { ChatApps } from '../components/ChatApps.tsx';
import { EmptyState, Loader, Notice, PageHeader, Section, StatCard, Stats, perform } from '../components/app.tsx';
import { TeamWork } from '../components/TeamWork.tsx';

const initials = (s: string) => s.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const Avatar = ({ name }: { name: string }) => <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/12 text-xs font-semibold text-primary" aria-hidden>{initials(name)}</span>;

// People ------------------------------------------------------------------------------------------------------------

interface Choices { departments: string[]; authorities: string[]; needsDecision: boolean; /** Who adds people without waiting for a decision. */ alone?: string[]; /** How many people a hire needs. */ approvals?: 1 | 2; hiring: { id: string; title: string }[]; org?: string; teams: string[]; importedAt?: string }
interface Person { decision?: string; id: string; login: string; position: string; department: string; authority: string; status: string; manager?: string; teams: string[]; access: Record<string, string>; heldBelow: string[]; onboarding?: { done: boolean; at?: string; by?: string; since?: string } }

interface Unlisted { login: string; githubId: number; teams: string[] }
interface PeopleData { people: Person[]; /** In the GitHub teams that were read, not in the registry yet. */ unlisted?: Unlisted[]; signInRequired: boolean; choices: Choices; departments?: Department[]; /** False on a company server for someone who may not add people. */ canManage?: boolean; /** On a company server: who is signed in, and whether they may change the hiring rule. */ me?: string; mayRule?: boolean }
/** `company_owner` and `external-communication` as a person would write them. */
const plain = (id: string) => id.replace(/[_-]/g, ' ');
const readable = (id: string) => plain(id).replace(/^./, (c) => c.toUpperCase());
/** Whether the person here may add people on their own word. Without a server the page does not know who that is, so it offers it and the answer is checked. */
const mayAlone = (d: PeopleData) => { const alone = d.choices.alone ?? []; return d.me ? alone.includes(d.me) : alone.length > 0; };
/** The owner who set the company up was never hired, so there is nothing to onboard them for. */
const founder = (p: Person) => p.authority === 'company_owner' && !p.decision && !p.onboarding;
const hiringOptions = (c: Choices) => c.hiring.map((h) => ({ value: h.id, label: `${h.id}: ${h.title}` }));

/** The departments to choose from, by name. */
const departmentField = (d: PeopleData, value?: string): FormField => {
  const named = d.departments?.map((x) => ({ value: x.id, label: x.name })) ?? d.choices.departments;
  return named.length ? { name: 'department', label: 'Department', kind: 'select', options: named, required: true, ...(value ? { value } : {}) } : { name: 'department', label: 'Department', required: true };
};

function AddPerson({ d, label, variant, size, onDone, from, department }: { d: PeopleData; label: string; variant?: 'default' | 'outline' | 'ghost'; size?: 'sm'; onDone: () => void; from?: Unlisted; department?: string }) {
  const c = d.choices;
  const first = !d.people.length, alone = mayAlone(d);
  if (c.needsDecision && !c.hiring.length && !alone) {
    return <FormAction action="decision-propose" extra={{ action: 'hiring' }} label={label} variant={variant} size={size} icon={UserPlus} title="Propose the hire first" submit="Propose the hire" onDone={onDone}
      description="Adding a person is hiring, and no approved hiring decision is waiting to be used. Propose one. Once someone else approves it under Decisions, add the person here."
      fields={[{ name: 'title', label: 'Who is hired, and as what', required: true, placeholder: 'Hire Lee as designer' }, { name: 'artifact', label: 'File it is about', hint: 'A path in this workspace, such as the offer' }, ...byField(d.signInRequired)]} />;
  }
  const fields: FormField[] = [
    { name: 'id', label: 'Employee id', hint: 'A short name used here, such as lee', required: true, ...(from ? { value: from.login } : {}) },
    { name: 'login', label: 'GitHub username', required: true, ...(from ? { value: from.login } : {}) },
    { name: 'email', label: 'Work email', kind: 'email', required: true, hint: 'Kept in the registry, and not shown on this page' },
    { name: 'position', label: 'Position', required: true, placeholder: 'Designer' },
    departmentField(d, department),
    { name: 'authority', label: 'Authority', kind: 'select', options: c.authorities.map((a) => ({ value: a, label: readable(a) })), value: 'employee', required: true, hint: 'What they may approve and reach' },
  ];
  if (c.teams.length) fields.push({ name: 'teams', label: 'GitHub teams', kind: 'checks', options: c.teams, hint: 'Invites them to the organization and adds them to these' }, { name: 'repos', label: 'Repositories of their own', kind: 'area', hint: 'One to a line, ending in read, triage, write, maintain or admin', placeholder: 'owner/name=write' });
  if (!first) fields.push({ name: 'manager', label: 'Reports to', kind: 'select', options: [{ value: '', label: 'No one' }, ...d.people.map((p) => p.id)] });
  if (c.needsDecision) fields.push({ name: 'decision', label: 'Approved hiring decision', kind: 'select', options: alone ? [{ value: '', label: 'None: I decide this one' }, ...hiringOptions(c)] : hiringOptions(c), required: !alone, ...(alone ? { value: '' } : {}) }, ...byField(d.signInRequired));
  return <FormAction action="people-add" confirm label={label} variant={variant} size={size} icon={UserPlus} title={first ? 'Add the first person' : 'Add a person'} submit="Add" onDone={onDone} fields={fields}
    description={alone ? 'You may add people without a second approval, so this records the hiring decision for you. Choose Company owner to add another owner.' : c.needsDecision ? 'Their access follows their role and team.' : 'Add the company owner last: once there is one, adding a person needs an approved hiring decision.'} />;
}

function ReadTeams({ d, onDone }: { d: PeopleData; onDone: () => void }) {
  return <FormAction action="people-import" label={d.choices.org ? 'Read teams again' : 'Read teams from GitHub'} icon={RefreshCw} title="Read teams from GitHub" submit="Read teams" onDone={onDone}
    description="Reads the organization's teams, members and repositories with your GitHub sign-in. Nothing on GitHub changes."
    fields={[{ name: 'org', label: 'GitHub organization', required: true, value: d.choices.org ?? '' }, ...(d.people.length ? byField(d.signInRequired) : [])]} />;
}

/** What a person who comes in from GitHub is given: the same four answers whether they are synced or invited. */
const detailFields = (d: PeopleData): FormField[] => [
  departmentField(d),
  { name: 'position', label: 'Position', required: true, placeholder: 'Engineer' },
  { name: 'authority', label: 'Authority', kind: 'select', options: d.choices.authorities.map((a) => ({ value: a, label: readable(a) })), value: 'employee', required: true },
];

function SyncGitHub({ d, onDone }: { d: PeopleData; onDone: () => void }) {
  return <FormAction action="people-sync" confirm label="Sync with GitHub" icon={RefreshCw} title="Sync with GitHub" submit="Sync" onDone={onDone}
    description="Reads the organization, adds each member who is not here yet with the answers below, and onboards those whose teams are known. People already in their teams on GitHub change nothing there."
    fields={[{ name: 'org', label: 'GitHub organization', required: true, value: d.choices.org ?? '' }, ...detailFields(d), ...byField(d.signInRequired)]} />;
}

function InviteByEmail({ d, onDone }: { d: PeopleData; onDone: () => void }) {
  const c = d.choices;
  return <FormAction action="people-invite" confirm label="Invite by email" variant="outline" icon={UserPlus} title="Invite someone to GitHub" submit="Send the invitation" onDone={onDone}
    description="GitHub emails them an invitation to the organization with the teams you choose. Once they accept, Sync with GitHub adds them here with these answers."
    fields={[{ name: 'email', label: 'Their email', kind: 'email', required: true }, { name: 'org', label: 'GitHub organization', required: true, value: c.org ?? '' }, ...detailFields(d),
      ...(c.teams.length ? [{ name: 'teams', label: 'Teams', kind: 'checks' as const, options: c.teams }] : []),
      { name: 'repos', label: 'Repositories of their own', kind: 'area', hint: 'One to a line, ending in read, triage, write, maintain or admin', placeholder: 'owner/name=write' }, ...byField(d.signInRequired)]} />;
}

function Onboard({ d, person, onDone }: { d: PeopleData; person: Person; onDone: () => void }) {
  const c = d.choices;
  if (!c.org) return <div className="grid justify-items-start gap-2"><p className="text-sm text-muted-foreground">Read the teams from GitHub first, so the ones to grant are known.</p><ReadTeams d={d} onDone={onDone} /></div>;
  if (!person.decision && !c.hiring.length) return <p className="text-sm text-muted-foreground">Onboarding needs an approved hiring decision for this person. Propose one under Decisions.</p>;
  const again = Boolean(person.onboarding);
  const fields: FormField[] = [
    { name: 'teams', label: 'Teams', kind: 'checks', options: c.teams },
    { name: 'repos', label: 'Repositories of their own', kind: 'area', hint: 'One to a line, ending in read, triage, write, maintain or admin', placeholder: 'owner/name=write' },
  ];
  if (!person.decision) fields.push({ name: 'decision', label: 'Approved hiring decision', kind: 'select', options: hiringOptions(c), required: true });
  return <div><FormAction action="people-onboard" extra={{ id: person.id }} confirm label={again ? 'Finish onboarding' : 'Start onboarding'} icon={UserPlus} title={`Onboard ${person.id}?`} submit="Grant access" onDone={onDone}
    description={`This invites @${person.login} to ${c.org} on GitHub, grants the access you choose, and checks each grant.${again ? ' Leave teams and repositories empty to use the plan already started.' : ''}`}
    fields={[...fields, ...byField(d.signInRequired)]} /></div>;
}

function HiringRule({ d, onDone }: { d: PeopleData; onDone: () => void }) {
  const two = d.choices.approvals === 2;
  return <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"><p>{two ? 'Adding a person needs two people: one proposes it and another approves it.' : 'Any one company owner may add people. Each hire is recorded under Decisions.'}</p>
    {d.mayRule === false ? null : <FormAction action="hiring-rule" confirm label="Change" size="sm" icon={ShieldCheck} title="Who may add people" submit="Save" onDone={onDone} description="This is about adding people. Every other decision still needs someone other than the person who proposed it."
      fields={[{ name: 'approvals', label: 'Adding a person needs', kind: 'select', options: [{ value: '1', label: 'Any one company owner' }, { value: '2', label: 'Two people: one proposes, another approves' }], value: two ? '2' : '1', required: true }, ...byField(d.signInRequired)]} />}</div>;
}

export function PeoplePage() {
  const people = useApi<PeopleData>('people');
  const [open, setOpen] = useState<string | null>(null);
  const [view, setView] = useState('people');
  return (
    <>
      <PageHeader icon={Users} title="People" description="Your team, what each person may reach, and where onboarding stands." actions={people.data && people.data.canManage !== false ? <>{people.data.people.length ? <><SyncGitHub d={people.data} onDone={people.reload} /><InviteByEmail d={people.data} onDone={people.reload} /></> : <ReadTeams d={people.data} onDone={people.reload} />}<AddPerson d={people.data} label="Add a person" variant="default" onDone={people.reload} /></> : null} />
      <Loader loaded={people}>{(d) => {
        const all = d.people;
        if (!all.length) return <Card><EmptyState icon={UserPlus} title="No one is in the employee registry yet" action={<AddPerson d={d} label="Add the first person" onDone={people.reload} />}>Each person's access follows their role and team, so add them here first.</EmptyState></Card>;
        const units = d.departments ?? [], nameOf = (p: Person) => units.find((u) => u.people.includes(p.id))?.name ?? p.department;
        const place = { departments: units, people: all, signInRequired: d.signInRequired, onDone: people.reload };
        const person = all.find((p) => p.id === open);
        const onboarding = all.filter((p) => p.onboarding && !p.onboarding.done).length;
        return <>
          <Stats>
            <StatCard label="People" value={all.length} icon={Users} />
            <StatCard label="Active" value={all.filter((p) => p.status === 'active').length} tone="success" />
            <StatCard label="Onboarding" value={onboarding} tone={onboarding ? 'warning' : undefined} />
            <StatCard label="Departments" value={units.length || new Set(all.map((p) => p.department)).size} />
          </Stats>
          {d.canManage !== false && d.choices.needsDecision ? <HiringRule d={d} onDone={people.reload} /> : null}
          {d.canManage !== false && d.unlisted?.length ? <Card className="mb-6 grid gap-2 p-4"><div><h2 className="font-medium">In GitHub, not added here yet</h2><p className="text-sm text-muted-foreground">Read from {d.choices.org}'s teams. Sync with GitHub adds them all, or add one at a time.</p></div>
            <Listed items={d.unlisted} text={(u) => `${u.login} ${u.teams.join(' ')}`} label="GitHub members" size={8} loose>{(shown) => <div className="grid gap-2">{shown.map((u) => <div key={u.login} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"><div><span className="font-medium">@{u.login}</span> <span className="text-sm text-muted-foreground">{u.teams.length ? u.teams.join(', ') : 'no team'}</span></div><AddPerson d={d} from={u} label="Add" variant="outline" onDone={people.reload} /></div>)}</div>}</Listed></Card> : null}
          <div className="mb-4 flex flex-wrap items-center gap-2"><Tabs value={view} onValueChange={setView}><TabsList><TabsTrigger value="people">People</TabsTrigger><TabsTrigger value="departments">Departments</TabsTrigger></TabsList></Tabs>{view === 'departments' && units.length ? <span className="ml-auto"><AddDepartment {...place} /></span> : null}</div>
          {view === 'departments' ? <Departments {...place} onPerson={setOpen} hire={(id) => <AddPerson d={d} department={id} label="Add a new person" variant="ghost" size="sm" onDone={people.reload} />} /> :
          <Card className="overflow-hidden">
            <Listed items={all} text={(p) => `${p.id} ${p.login} ${p.position} ${nameOf(p)} ${p.authority}`} label="people" filter={{ label: 'Department', of: nameOf }}>{(shown) => <Table>
              <THead><TR className="hover:bg-transparent"><TH>Person</TH><TH>Position</TH><TH>Department</TH>{d.canManage === false ? null : <TH>Authority</TH>}<TH>Status</TH>{d.canManage === false ? null : <TH>Onboarding</TH>}</TR></THead>
              <TBody>{shown.map((p) => (
                <TR key={p.id} className="cursor-pointer" tabIndex={0} onClick={() => setOpen(p.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(p.id); }}>
                  <TD><div className="flex items-center gap-3"><Avatar name={p.id} /><div><div className="font-medium">{p.id}</div><div className="text-xs text-muted-foreground">@{p.login}</div></div></div></TD>
                  <TD>{p.position}</TD><TD>{nameOf(p)}</TD>{d.canManage === false ? null : <TD>{readable(p.authority)}</TD>}
                  <TD><Badge variant={toneOf(p.status)} className="capitalize">{p.status}</Badge></TD>
                  {d.canManage === false ? null : <TD>{p.onboarding ? <Badge variant={p.onboarding.done ? 'success' : 'warning'}>{p.onboarding.done ? 'Done' : 'In progress'}</Badge> : <span className="text-muted-foreground">{founder(p) ? 'Not needed' : 'Not started'}</span>}</TD>}
                </TR>))}</TBody>
            </Table>}</Listed>
          </Card>}
          <Dialog open={Boolean(person)} onOpenChange={(o) => { if (!o) setOpen(null); }}>
            {person ? <SheetContent aria-describedby={undefined}>
              <div className="flex items-center gap-3 pr-6"><Avatar name={person.id} /><div><DialogTitle className="text-lg font-semibold">{person.id}</DialogTitle><p className="text-sm text-muted-foreground">{person.position} · {nameOf(person)}</p></div></div>
              <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">GitHub</dt><dd>@{person.login}</dd><dt className="text-muted-foreground">Authority</dt><dd>{readable(person.authority)}</dd>
                <dt className="text-muted-foreground">Reports to</dt><dd>{person.manager ?? 'No one'}</dd><dt className="text-muted-foreground">Teams</dt><dd>{person.teams.join(', ') || 'None imported'}</dd>
              </dl>
              {person.status === 'active' && units.length ? <div><MovePerson key={person.id} {...place} person={person} /></div> : null}
              <Section title="May reach">
                {Object.keys(person.access).length ? <ul className="divide-y rounded-lg border">{Object.entries(person.access).map(([r, a]) => <li key={r} className="flex items-center justify-between px-3 py-2 text-sm"><span className="font-mono text-xs">{r}</span><Badge variant="outline">{a}</Badge></li>)}</ul> : <p className="text-sm text-muted-foreground">No repository.</p>}
              </Section>
              {person.heldBelow.length ? <Notice>Held below their GitHub access: {person.heldBelow.join(', ')}</Notice> : null}
              <Section title="Onboarding">{person.onboarding?.done ? <p className="text-sm">Onboarded {when(person.onboarding.at!)} by {person.onboarding.by}.</p> : founder(person) ? <p className="text-sm text-muted-foreground">Not needed: they set the company up, so they were not hired. Their access comes from their own GitHub teams.</p>
                : <><p className="text-sm text-muted-foreground">{person.onboarding ? `Started ${when(person.onboarding.since!)} and not finished.` : 'Not started.'}</p>{person.status === 'active' ? <Onboard d={d} person={person} onDone={people.reload} /> : null}</>}</Section>
            </SheetContent> : null}
          </Dialog>
        </>;
      }}</Loader>
    </>
  );
}

// Decisions ---------------------------------------------------------------------------------------------------------

interface Decision { id: string; title: string; action: string; state: string; proposedBy: string; proposerKind: string; proposedAt: string; artifact?: string; sources: string[]; approval?: { by: string; authority?: string; at: string; reason: string }; rejection?: { by: string; at: string; reason: string }; approvers: string[]; /** On a company server: why the person signed in cannot approve it. */ blocked?: string }
const OPEN_STATES = ['proposed', 'historical_unverified', 'stale'];
const STATE_LABEL: Record<string, string> = { proposed: 'Waiting', historical_unverified: 'Not verified', stale: 'Approve again', approved: 'Approved', rejected: 'Rejected' };

function DecideDialog({ d, approve, signInRequired, onClose, onDone }: { d: Decision; approve: boolean; signInRequired: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [by, setBy] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const body = { id: d.id, reason, ...(signInRequired ? {} : { by }), ...(approve ? { confirm: true } : {}) };
    if (await perform(() => act(approve ? 'decision-approve' : 'decision-reject', body), onDone)) onClose();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{approve ? 'Approve this decision?' : 'Reject this decision?'}</DialogTitle><DialogDescription>{d.title}. {approve ? `Once approved, ${plain(d.action)} can be carried out.` : 'The proposal is kept with your reason.'}</DialogDescription></DialogHeader>
        {signInRequired ? <p className="text-sm text-muted-foreground">You decide as your GitHub sign-in.</p>
          : <Field label="Decided by" hint="Your employee id, or me" htmlFor="by"><Input id="by" autoFocus value={by} onChange={(e) => setBy(e.target.value)} /></Field>}
        <Field label="Reason" htmlFor="reason"><Textarea id="reason" autoFocus={signInRequired} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant={approve ? 'default' : 'destructive'} disabled={busy || !reason.trim() || (!signInRequired && !by.trim())} onClick={submit}>{approve ? 'Approve' : 'Reject'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DecisionsPage() {
  const data = useApi<{ decisions: Decision[]; signInRequired: boolean; actions: string[] }>('decisions');
  const [tab, setTab] = useState('open');
  const [deciding, setDeciding] = useState<{ d: Decision; approve: boolean } | null>(null);
  return (
    <>
      <PageHeader icon={ScrollText} title="Decisions" description="Proposals waiting for a decision, and the record of what was decided." actions={<>
        <Tabs value={tab} onValueChange={setTab}><TabsList><TabsTrigger value="open">Waiting</TabsTrigger><TabsTrigger value="decided">Decided</TabsTrigger></TabsList></Tabs>
        {data.data ? <FormAction action="decision-propose" label="Propose" variant="default" title="Propose a decision" submit="Propose" onDone={data.reload} description="Someone else approves or rejects it. Only hiring may be approved by the owner who proposed it."
          fields={[
            { name: 'title', label: 'What to decide', required: true },
            { name: 'action', label: 'Kind', kind: 'select', options: data.data.actions.map((a) => ({ value: a, label: readable(a) })), value: 'other', required: true },
            { name: 'artifact', label: 'File it is about', hint: 'A path in this workspace. If the file changes after approval, it must be approved again' },
            { name: 'sources', label: 'Sources', kind: 'area', hint: 'Links or files it rests on, one to a line' },
            ...byField(data.data.signInRequired),
          ]} /> : null}</>} />
      <Loader loaded={data}>{({ decisions, signInRequired }) => {
        const shown = decisions.filter((d) => OPEN_STATES.includes(d.state) === (tab === 'open'));
        if (!shown.length) return <Card><EmptyState icon={ShieldCheck} title={tab === 'open' ? 'No decisions are waiting' : 'Nothing decided yet'}>{tab === 'open' ? 'Proposals from people and assistants appear here for approval.' : 'Approved and rejected proposals are kept here as the record.'}</EmptyState></Card>;
        return <><Listed key={tab} items={shown} text={(d) => `${d.id} ${d.title} ${d.action} ${d.proposedBy} ${d.artifact ?? ''}`} label="decisions" size={12} filter={{ label: 'Kind', of: (d) => d.action, name: readable }} loose>{(some) => <div className="grid gap-4 @2xl:grid-cols-2">{some.map((d) => (
          <Card key={d.id} className="flex flex-col">
            <CardHeader><div className="flex items-start gap-3"><CardTitle className="flex-1">{d.title}</CardTitle><Badge variant={toneOf(d.state)}>{STATE_LABEL[d.state] ?? d.state}</Badge></div><CardDescription>{d.id} · {plain(d.action)}</CardDescription></CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-1.5">
                {d.artifact ? <><dt className="text-muted-foreground">About</dt><dd className="font-mono text-xs">{d.artifact}</dd></> : null}
                <dt className="text-muted-foreground">Proposed by</dt><dd>{d.proposedBy}{d.proposerKind === 'agent' ? ' (assistant)' : ''} · {when(d.proposedAt)}</dd>
                {d.approvers.length ? <><dt className="text-muted-foreground">Who decides</dt><dd>{d.approvers.map(plain).join(' or ')}</dd></> : null}
              </dl>
              {d.state === 'stale' ? <Notice>The file it approved has changed since, so it needs approving again.</Notice> : null}
              {d.approval ? <p>Approved by {d.approval.by}{d.approval.authority ? ` as ${plain(d.approval.authority)}` : ''}, {when(d.approval.at)}: {d.approval.reason}</p> : null}
              {d.rejection ? <p>Rejected by {d.rejection.by}, {when(d.rejection.at)}: {d.rejection.reason}</p> : null}
              {d.sources.length ? <p className="text-muted-foreground">Sources: {d.sources.join(', ')}</p> : null}
            </CardContent>
            {OPEN_STATES.includes(d.state) ? <CardFooter className="mt-auto">{d.blocked ? <p className="w-full text-sm text-muted-foreground">You cannot approve this: {d.blocked}.</p> : <Button size="sm" onClick={() => setDeciding({ d, approve: true })}><Check />Approve</Button>}<Button size="sm" variant="outline" onClick={() => setDeciding({ d, approve: false })}><X />Reject</Button></CardFooter> : null}
          </Card>))}</div>}</Listed>
          {deciding ? <DecideDialog d={deciding.d} approve={deciding.approve} signInRequired={signInRequired} onClose={() => setDeciding(null)} onDone={data.reload} /> : null}
        </>;
      }}</Loader>
    </>
  );
}

// Briefings ---------------------------------------------------------------------------------------------------------

interface Briefing { title: string; role: string; status: string; updatedAt: number; text?: string[] }
interface HubBriefing { title: string; role: string; workspace: string; read: boolean; at: number; lines: string[] }

export function BriefingsPage() {
  const data = useApi<{ briefings: Briefing[]; hub?: { from: string; briefings: HubBriefing[] }; note?: string }>('briefings');
  return (
    <>
      <PageHeader icon={BookOpen} title="Briefings" description="What each reporting assistant sent you, newest first." />
      <Loader loaded={data}>{({ briefings, hub, note }) => {
        const all = [...briefings.map((b) => ({ title: b.title, role: b.role, at: b.updatedAt, lines: b.text ?? [], tag: b.status, where: '' })),
          ...(hub?.briefings ?? []).map((b) => ({ title: b.title, role: b.role, at: b.at, lines: b.lines, tag: b.read ? 'read' : 'unread', where: b.workspace }))].sort((a, b) => b.at - a.at);
        if (!all.length) return <Card><EmptyState icon={BookOpen} title="No briefings yet">An assistant that reports sends one each time it runs. Turn one on under Assistants.</EmptyState></Card>;
        return <>{note ? <p className="mb-4 text-sm text-muted-foreground">{note}</p> : null}
          <Listed items={all} text={(b) => `${b.title} ${b.role} ${b.where} ${b.lines.join(' ')}`} label="briefings" size={10} filter={{ label: 'Assistant', of: (b) => b.role }} loose>{(shown) => <ol className="relative grid gap-4 border-l pl-6">{shown.map((b, i) => (
            <li key={i} className="relative"><span className="absolute -left-[31px] top-5 size-2.5 rounded-full bg-primary ring-4 ring-background" aria-hidden />
              <Card><CardHeader><div className="flex items-start gap-3"><CardTitle className="flex-1">{b.title}</CardTitle><Badge variant={toneOf(b.tag)} className="capitalize">{b.tag}</Badge></div>
                <CardDescription className="flex items-center gap-1.5"><Bot className="size-3.5" aria-hidden />{b.role}{b.where ? ` · ${b.where}` : ''} · {when(b.at)}</CardDescription></CardHeader>
                {b.lines.length ? <CardContent className="grid gap-2 pt-2">{b.lines.map((l, j) => <p key={j} className="leading-relaxed">{l}</p>)}</CardContent> : <div className="pb-4" />}
              </Card></li>))}</ol>}</Listed></>;
      }}</Loader>
    </>
  );
}

// Role assistants ---------------------------------------------------------------------------------------------------

interface Role { name: string; title: string; state: string; runner: string; cadence: string; events: string[]; origin: string; description: string; behind?: string; needs: string[]; /** What it still needs, given in one form. */ setup?: { connect: string[]; unbuilt: string[]; ask: ('repositories' | 'objectives' | 'finance')[] }; /** On a company server, for one that works through a coding agent: whether an agent is signed in there. */ agent?: boolean; /** It is on, and runs on a computer. */ elsewhere?: boolean; next?: number }
interface RolesData { roles: Role[]; refused: { path: string; errors: string[] }[]; limits: { error?: string; limits?: Record<string, number>; changed?: string[] } }

const ASKED = { repositories: 'the repositories it reads', objectives: 'what the company works toward', finance: 'your spending and monthly budget' };
function needsOf(s: NonNullable<Role['setup']>): string {
  if (s.unbuilt.length) return `It uses ${s.unbuilt.map((c) => CONNECTION[c] ?? c).join(', ')}, which cannot be connected yet.`;
  const asks = s.ask.map((a) => ASKED[a]);
  return [asks.length ? `It needs to know ${asks.join(' and ')}.` : '', s.connect.length ? `It uses ${s.connect.map((c) => CONNECTION[c] ?? c).join(', ')}.` : ''].filter(Boolean).join(' ');
}

/** Everything one assistant needs in one form: what it uses is connected, and it is switched on. */
function SetUpRole({ r, tools, onDone }: { r: Role; tools?: { repositories?: string[]; known?: string[] }; onDone: () => void }) {
  const ask = r.setup!.ask, known = [...new Set([...(tools?.known ?? []), ...(tools?.repositories ?? [])])];
  return <FormAction action="role-setup" extra={{ name: r.name }} label="Set up" icon={Plug} size="sm" title={`Set up ${r.title}`} submit="Turn it on" onDone={onDone}
    description={`${r.setup!.connect.length ? `This connects ${r.setup!.connect.map((c) => CONNECTION[c] ?? c).join(', ')} with ${onHost ? "the server's" : 'your'} GitHub sign-in. ` : ''}It only reads. Anything it wants to write waits in the Inbox until someone approves it.`}
    fields={[
      ...(ask.includes('repositories') ? [known.length ? { name: 'repositories', label: 'Repositories it reads', kind: 'checks' as const, options: known, required: true } : { name: 'repositories', label: 'Repositories it reads', kind: 'area' as const, required: true, hint: 'owner/name, one to a line' }] : []),
      ...(ask.includes('objectives') ? [{ name: 'objectives', label: 'What the company works toward', kind: 'area' as const, required: true, hint: 'One objective to a line', placeholder: 'Ten paying customers by March' }] : []),
      ...(ask.includes('finance') ? [{ name: 'monthBudget', label: 'Monthly budget', required: true, placeholder: '5000' }, { name: 'spending', label: 'What was spent, by month', kind: 'area' as const, required: true, hint: 'A month and an amount, one pair to a line', placeholder: '2026-11, 4200\n2026-12, 4650' }] : []),
    ]} />;
}

export function RolesPage() {
  const data = useApi<RolesData>('roles');
  const [running, setRunning] = useState('');
  const tools = useApi<{ repositories?: string[]; known?: string[] }>('connections').data;
  const runIt = async (name: string) => { setRunning(name); await perform(() => act('role-run', { name }), data.reload); setRunning(''); };
  const [filter, setFilter] = useState('all');
  return (
    <>
      <PageHeader icon={Bot} title="Assistants" description="The assistants that work for you: what each one reads, when it runs, and whether it is on." actions={
        <Tabs value={filter} onValueChange={setFilter}><TabsList><TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="on">On</TabsTrigger><TabsTrigger value="off">Off</TabsTrigger></TabsList></Tabs>} />
      <Loader loaded={data}>{({ roles, refused, limits }) => {
        const on = roles.filter((r) => r.state === 'on').length;
        const needs = roles.filter((r) => r.state !== 'on' && r.setup).length;
        const shown = roles.filter((r) => filter === 'all' || (filter === 'on' ? r.state === 'on' : r.state !== 'on'));
        return <>
          <Stats><StatCard label="Assistants" value={roles.length} icon={Bot} /><StatCard label="On" value={on} tone="success" /><StatCard label="Need setup" value={needs} tone={needs ? 'warning' : undefined} hint={needs ? 'Press Set up on its card' : 'All have what they need'} /><StatCard label="Ready, and off" value={roles.length - on - needs} /></Stats>
          {refused.length ? <div className="mb-4 grid gap-2">{refused.map((x) => <Notice key={x.path}>Not loaded: <span className="font-mono text-xs">{x.path}</span>. {x.errors.join('; ')}</Notice>)}</div> : null}
          <Listed key={filter} items={shown} text={(r) => `${r.name} ${r.title} ${r.description} ${r.cadence}`} label="assistants" size={12} loose>{(some) => <div className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">{some.map((r) => (
            <Card key={r.name} className={cn('flex flex-col', r.state === 'on' && 'ring-1 ring-primary/25')}>
              <CardHeader><div className="flex items-start gap-3">
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', r.state === 'on' ? 'bg-primary/12 text-primary' : 'bg-muted text-muted-foreground')}><Bot className="size-5" aria-hidden /></span>
                <div className="min-w-0 flex-1"><CardTitle>{r.title}</CardTitle><CardDescription>{r.cadence}{r.events.length ? `, and on ${r.events.join(', ')}` : ''}</CardDescription></div>
                {r.state !== 'on' && r.setup ? <Badge variant="warning">{r.setup.unbuilt.length ? 'Not built yet' : 'Needs setup'}</Badge> : r.state !== 'on' && r.agent === false ? <Badge variant="warning">Needs an agent</Badge>
                  : <Switch checked={r.state === 'on'} disabled={!can('role')} aria-label={(r.state === 'on' ? 'Turn off ' : 'Turn on ') + r.title} onCheckedChange={(v) => void perform(() => act('role', { name: r.name, on: v }), data.reload)} />}
              </div></CardHeader>
              <CardContent className="grid gap-3 pt-3 text-sm"><p className="leading-relaxed text-muted-foreground">{r.description}</p>
                {r.behind ? <Notice>This copy is {r.behind}.</Notice> : null}
                {r.setup ? <div className="grid justify-items-start gap-2"><p>{needsOf(r.setup)}</p>{!r.setup.unbuilt.length && can('role-setup') ? <SetUpRole r={r} {...(tools ? { tools } : {})} onDone={data.reload} /> : null}</div> : null}
                {r.agent === false ? <div className="grid justify-items-start gap-2"><p>It works through a coding agent, and none is signed in on this server.</p>{can('role') ? <SignInButton what="server-chat" name="Claude Code" onDone={data.reload} /> : null}</div> : null}
                {r.elsewhere ? <div className="grid justify-items-start gap-2"><p>It runs on someone's own computer now.</p>{can('role') && r.agent !== false && !r.setup ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('role', { name: r.name, on: true }), data.reload)}>Run it on this server</Button> : null}</div> : null}</CardContent>
              <CardFooter className="mt-auto text-xs text-muted-foreground"><span>{r.next ? `Next ${new Date(r.next).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : r.runner}</span>{r.state === 'on' && r.agent !== false && !r.setup && can('role-run') ? <Button size="sm" variant="outline" className="ml-auto" disabled={running === r.name} onClick={() => void runIt(r.name)}><Play />{running === r.name ? 'Running' : 'Run now'}</Button> : <span className="ml-auto">{r.origin}</span>}</CardFooter>
            </Card>))}</div>}</Listed>
          {limits.limits ? <details className="mt-6 rounded-xl border bg-card p-4 text-sm"><summary className="cursor-pointer font-medium">Limits every assistant works within</summary>
            <dl className="mt-3 grid grid-cols-[140px_1fr] gap-x-4 gap-y-1.5">{Object.entries(limits.limits).map(([k, v]) => <Fragment key={k}><dt className="capitalize text-muted-foreground">{k}</dt><dd className="tabular-nums">{v}{limits.changed?.includes(k) ? ' (set by the company)' : ''}</dd></Fragment>)}</dl></details>
            : limits.error ? <div className="mt-6"><Notice>Limits: {limits.error}</Notice></div> : null}
        </>;
      }}</Loader>
    </>
  );
}

// Runs and spend ----------------------------------------------------------------------------------------------------

interface Run { role: string; outcome: string; trigger: string; at: string; findings: number; spent: number; reason?: string }
interface Spend { role: string; spent: number; budget: number; runs: number; ok: number; failed: number; refused: number }
const money = (n: number) => '$' + n.toFixed(2);

export function RunsPage() {
  const data = useApi<{ runs: Run[]; spend: Spend[]; note?: string }>('roleruns');
  return (
    <>
      <PageHeader icon={Activity} title="Spending" description="Every assistant run this month, what it found, and what it cost against its budget." />
      <Loader loaded={data}>{({ runs, spend, note }) => {
        const used = spend.filter((s) => s.runs);
        const total = spend.reduce((n, s) => n + s.spent, 0);
        const budget = spend.reduce((n, s) => n + s.budget, 0);
        const failed = runs.filter((r) => r.outcome === 'failed').length;
        return <>
          {note ? <p className="mb-4 text-sm text-muted-foreground">{note}</p> : null}
          <Stats><StatCard label="Spent this month" value={money(total)} hint={budget ? `of ${money(budget)} in budgets` : 'No budgets set'} icon={CircleDollarSign} /><StatCard label="Runs" value={runs.length} icon={Activity} /><StatCard label="Failed" value={failed} tone={failed ? 'destructive' : undefined} icon={TriangleAlert} /><StatCard label="Findings" value={runs.reduce((n, r) => n + r.findings, 0)} /></Stats>
          {used.length ? <Card className="mb-6 overflow-hidden"><div className="border-b px-5 py-3 font-medium">Budgets by assistant</div><Listed items={used} text={(s) => s.role} label="budgets" size={10}>{(shown) => <Table>
            <THead><TR className="hover:bg-transparent"><TH>Assistant</TH><TH>Used</TH><TH className="text-right">Runs</TH><TH className="text-right">Failed</TH><TH className="text-right">Held by budget</TH></TR></THead>
            <TBody>{shown.map((s) => { const pct = s.budget ? Math.min(100, (s.spent / s.budget) * 100) : 0; return (
              <TR key={s.role}><TD className="font-medium">{s.role}</TD><TD><div className="flex items-center gap-3"><div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted"><div className={cn('h-full rounded-full', pct > 90 ? 'bg-destructive' : pct > 70 ? 'bg-warning' : 'bg-primary')} style={{ width: `${pct}%` }} /></div><span className="tabular-nums text-muted-foreground">{money(s.spent)} of {money(s.budget)}</span></div></TD>
                <TD className="text-right tabular-nums">{s.runs}</TD><TD className="text-right tabular-nums">{s.failed}</TD><TD className="text-right tabular-nums">{s.refused}</TD></TR>); })}</TBody></Table>}</Listed></Card> : null}
          {runs.length ? <Card className="overflow-hidden"><div className="border-b px-5 py-3 font-medium">Recent runs</div><Listed items={runs} text={(r) => `${r.role} ${r.outcome} ${r.trigger} ${r.reason ?? ''}`} label="runs" filter={{ label: 'Outcome', of: (r) => r.outcome }}>{(shown) => <Table>
            <THead><TR className="hover:bg-transparent"><TH>Assistant</TH><TH>Outcome</TH><TH>Started by</TH><TH>When</TH><TH className="text-right">Findings</TH><TH className="text-right">Cost</TH></TR></THead>
            <TBody>{shown.map((r, i) => <TR key={i}><TD><div className="font-medium">{r.role}</div>{r.reason ? <div className="text-xs text-muted-foreground">{r.reason}</div> : null}</TD><TD><Badge variant={toneOf(r.outcome)} className="capitalize">{r.outcome}</Badge></TD><TD>{r.trigger}</TD><TD className="text-muted-foreground">{when(r.at)}</TD><TD className="text-right tabular-nums">{r.findings}</TD><TD className="text-right tabular-nums">{money(r.spent)}</TD></TR>)}</TBody></Table>}</Listed></Card>
            : <Card><EmptyState icon={Activity} title="No assistant has run yet">Turn one on in Assistants, and its runs and costs appear here.</EmptyState></Card>}
        </>;
      }}</Loader>
      {can('company-setting') ? <TeamWork /> : null}
    </>
  );
}

// Connections -------------------------------------------------------------------------------------------------------

interface Connection { name: string; connected: boolean; kind: string; viaGitHub?: boolean; /** False when nothing reads or writes it yet. */ built?: boolean; usedBy: string[] }
const CONNECTION: Record<string, string> = { ci: 'CI runs (ci)', 'pull-requests': 'Pull requests', issues: 'Issues', releases: 'Releases', 'dependency-alerts': 'Dependency alerts', calendar: 'Calendar', drive: 'Google Drive files', messages: 'Messages', 'github-issue': 'GitHub issues they write', 'repo-doc': 'Documents they write, as a pull request', 'drive-doc': 'Google Drive documents they write', message: 'Messages they send' };

/** Everything the company signs in to, in one list. */
function Services() {
  const server = useApi<Hosted | { mode: 'computer' }>('server'), d = server.data;
  return (
    <div className="grid gap-4">
      {d?.mode === 'server' && d.note ? <Notice tone={d.note.ok ? 'info' : 'warning'}>{d.note.text}</Notice> : null}
      {d?.mode === 'server' ? <ServerConnections d={d} reload={server.reload} /> : null}
      {d?.mode === 'computer' ? <Notice tone="info">On this computer, GitHub and Google Drive are connected on the <a className="font-medium text-primary underline" href="/app/setup">Set up page</a>, and Claude Code and the other agents on the <a className="font-medium text-primary underline" href="/app/agents">Agents page</a>.</Notice> : null}
      <ChatApps />
      {can('social-connect') ? <SocialAccounts /> : null}
    </div>
  );
}

export function ConnectionsPage() {
  const [tab, setTab] = useState('services');
  return (
    <>
      <PageHeader icon={Plug} title="Connections" description="What your company is signed in to, and what your assistants may read and write." />
      <Tabs value={tab} onValueChange={setTab} className="mb-4"><TabsList><TabsTrigger value="services">Services</TabsTrigger><TabsTrigger value="assistants">For assistants</TabsTrigger></TabsList></Tabs>
      {tab === 'services' ? <Services /> : <ForAssistants />}
    </>
  );
}

function ForAssistants() {
  const data = useApi<{ connections: Connection[]; repositories?: string[]; known?: string[] }>('connections');
  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground">The tools your assistants read from and write to. Nothing is read until you turn it on.</p>
      <Loader loaded={data}>{({ connections, repositories = [], known = [] }) => {
        if (!connections.length) return <Card><EmptyState icon={Plug} title="No tools to connect">Assistants you add list the tools they need here.</EmptyState></Card>;
        const later = connections.filter((c) => c.built === false && !c.connected).map((c) => CONNECTION[c.name] ?? c.name);
        return <>
        <Card className="mb-6 flex flex-wrap items-center gap-3 p-4"><div className="min-w-0 flex-1"><h2 className="font-medium">Repositories your assistants read</h2><p className="break-words text-sm text-muted-foreground">{repositories.length ? repositories.join(', ') : 'None yet. Choose them, then connect issues, pull requests, ci or releases below.'}</p></div>
          <FormAction action="role-repositories" label="Choose" icon={GitBranch} title="Repositories your assistants read" submit="Save" onDone={data.reload} description="The first one is also where they propose issues, once you approve each."
            fields={[known.length ? { name: 'repositories', label: 'Repositories', kind: 'checks', options: [...new Set([...known, ...repositories])], value: repositories } : { name: 'repositories', label: 'Repositories', kind: 'area', hint: 'owner/name, one to a line', value: repositories.join('\n') }]} /></Card>
        <div className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">{connections.filter((c) => c.built !== false || c.connected).map((c) => (
          <Card key={c.name} className="flex flex-col">
            <CardHeader><div className="flex items-start gap-3">
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', c.connected ? 'bg-success/12 text-success' : 'bg-muted text-muted-foreground')}><Plug className="size-5" aria-hidden /></span>
              <div className="min-w-0 flex-1"><CardTitle>{CONNECTION[c.name] ?? c.name}</CardTitle><CardDescription>{c.kind === 'source' ? 'Assistants read it' : 'Assistants write to it after you approve'}</CardDescription></div>
              <Switch checked={c.connected} disabled={!can('connection')} aria-label={(c.connected ? 'Disconnect ' : 'Connect ') + c.name} onCheckedChange={(on) => void perform(() => act('connection', { name: c.name, on }), data.reload)} />
            </div></CardHeader>
            <CardContent className="pt-3 text-sm text-muted-foreground">{c.built === false ? 'This version cannot read it yet.' : c.viaGitHub ? (onHost ? 'Uses this server\'s GitHub sign-in.' : 'Uses your GitHub sign-in on this computer.') : 'Connected for this workspace.'}</CardContent>
            <CardFooter className="mt-auto text-xs text-muted-foreground">{c.usedBy.length ? <>Used by {c.usedBy.join(', ')}</> : 'No assistant uses it yet'}<Badge variant={c.connected ? 'success' : 'secondary'} className="ml-auto">{c.connected ? 'Connected' : 'Not connected'}</Badge></CardFooter>
          </Card>))}</div>
        {later.length ? <p className="mt-4 text-sm text-muted-foreground">Not built yet: {later.join(', ')}.</p> : null}</>;
      }}</Loader>
    </>
  );
}
