// Who can open and change each repository on GitHub, what the company should not leave as it is, and changing it here.
import { KeyRound, UserPlus } from 'lucide-react';
import { can, useApi } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { REPO_LEVELS, untilField } from './AccessMore.tsx';
import { Badge } from './ui/badge.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';
import { Field, NativeSelect } from './ui/input.tsx';
import { Loader, Notice } from './app.tsx';
import { FormAction } from './forms.tsx';

type Level = 'none' | 'read' | 'triage' | 'write' | 'maintain' | 'admin';
interface Change { kind: 'team' | 'person' | 'everyone'; who: string; from: Level; to: Level }
interface Access { repo: string; private: boolean; company: boolean; teams: { team: string; level: Level; people: string[] }[]; people: { login: string; level: Level; person?: string }[]; everyone?: Level; findings: { text: string; fix?: Change; effect?: string }[] }
interface Reply { repos: string[]; mayChange: boolean; teams?: string[]; needs?: string; access?: Access }

const WORDS: Record<Level, string> = { none: 'No access', read: 'Read', triage: 'Read and sort issues', write: 'Change', maintain: 'Change and manage', admin: 'Everything' };
const LEVELS = (['none', 'read', 'write', 'admin'] as const).map((value) => ({ value, label: WORDS[value] }));

export function RepoAccess({ people = [], changed }: { /** Whom access can be given to by name. */ people?: string[]; changed?: () => void }) {
  const repo = useLocation().query.get('repo') ?? '', setRepo = (r: string) => setQuery('repo', r);
  const data = useApi<Reply>(`repo-access${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`);
  const done = () => { data.reload(); changed?.(); };
  return <Loader loaded={data}>{(d) => {
    const a = d.access;
    if (!a) return <p className="text-sm text-muted-foreground">No repositories yet. Press Bring up to date under Records and copies.</p>;
    const change = (kind: Change['kind'], who: string, from: Level, name: string) => !d.mayChange ? null : (
      <FormAction action="repo-access-change" confirm extra={{ repo: a.repo, kind, who, from }} label="Change" size="sm" variant="ghost" title={`Change what ${name} may do`} submit="Change" onDone={done}
        description={kind === 'everyone' ? 'This is the organization\'s setting and counts for every repository. Someone in a team with more keeps that.' : `On ${a.repo}. It counts on GitHub at once.`}
        fields={[{ name: 'to', label: 'Access', kind: 'select', value: from, options: kind === 'everyone' ? LEVELS.slice(0, 2) : LEVELS.some((l) => l.value === from) ? LEVELS : [...LEVELS, { value: from, label: WORDS[from] }] }]} />);
    const row = (key: string, name: string, note: string, level: Level, action: React.ReactNode) => <li key={key} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"><div className="min-w-0 flex-1"><p className="break-words font-medium">{name}</p>{note ? <p className="break-words text-xs text-muted-foreground">{note}</p> : null}</div><Badge variant="outline">{WORDS[level]}</Badge>{action}</li>;
    const free = (d.teams ?? []).filter((t) => !a.teams.some((x) => x.team === t));
    return <div className="grid gap-4">
      <Field label="Repository" htmlFor="access-repo"><NativeSelect id="access-repo" className="max-w-md" value={a.repo} onChange={(e) => setRepo(e.target.value)}>{d.repos.map((r) => <option key={r} value={r}>{r}</option>)}</NativeSelect></Field>
      {d.needs ? <Notice>GitHub does not let your company's app read which teams have this repository, so they are shown as they were at the last sync, and nothing can be changed from here. {d.needs}</Notice> : null}
      {a.findings.map((f) => <Notice key={f.text} tone="warning"><div className="grid justify-items-start gap-2"><p>{f.text}</p>
        {f.fix && d.mayChange ? <FormAction action="repo-access-change" confirm extra={{ repo: a.repo, ...f.fix }} label="Close it" size="sm" variant="default" title="Close this access?" submit="Close it" onDone={done} description={f.effect} fields={[]} /> : null}</div></Notice>)}
      {a.company && !a.findings.length ? <Notice tone="info">Only those who run the company can open its records on GitHub.</Notice> : null}
      <Card><CardHeader><div className="flex items-start gap-3"><KeyRound className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /><div><CardTitle>Who can open {a.repo}</CardTitle><CardDescription>{a.private ? 'A private repository' : 'A public repository: everyone can read it'}. Read from GitHub just now. Owners of the organization can always open everything.</CardDescription></div></div></CardHeader>
        <CardContent className="grid gap-3 pt-3">
          <ul className="divide-y rounded-lg border">
            {a.everyone ? row('everyone', 'Every member of the organization', 'On every repository', a.everyone, change('everyone', '', a.everyone, 'every member')) : null}
            {a.teams.map((t) => row(`t-${t.team}`, `Team ${t.team}`, t.people.join(', '), t.level, change('team', t.team, t.level, `team ${t.team}`)))}
            {a.people.map((p) => row(`p-${p.login}`, p.person ?? p.login, p.person ? `${p.login} on GitHub` : 'Not in your company\'s people', p.level, change('person', p.login, p.level, p.person ?? p.login)))}
          </ul>
          {a.everyone ? null : <p className="text-xs text-muted-foreground">GitHub does not tell this server what every member gets by default.</p>}
          {d.mayChange && people.length && can('repo-give') ? <div><FormAction action="repo-give" confirm extra={{ repo: a.repo }} label="Give a person access" icon={UserPlus} size="sm" title={`Give a person access to ${a.repo}`} submit="Give access" onDone={done} description="For one person, beside their teams. For everyone who does the same work, a team is easier to look after." fields={[{ name: 'person', label: 'Who', kind: 'select', required: true, options: people }, { name: 'level', label: 'What they may do', kind: 'select', options: REPO_LEVELS }, untilField()]} /></div> : null}
          {d.mayChange ? free.length ? <div><FormAction action="repo-access-change" confirm extra={{ repo: a.repo, kind: 'team', from: 'none' }} label="Give a team access" icon={UserPlus} size="sm" title={`Give a team access to ${a.repo}`} submit="Give access" onDone={done} fields={[{ name: 'who', label: 'Team', kind: 'select', required: true, options: free }, { name: 'to', label: 'Access', kind: 'select', options: LEVELS.slice(1) }]} /></div> : null
            : <p className="text-xs text-muted-foreground">Only the company owner changes this.</p>}
        </CardContent></Card>
    </div>;
  }}</Loader>;
}
