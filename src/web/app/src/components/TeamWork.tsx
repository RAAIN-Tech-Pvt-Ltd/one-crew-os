// What coding agents did for the company, by person, agent and repository: the record the terminal's "runs team" prints.
import { useState } from 'react';
import { Bot } from 'lucide-react';
import { useApi } from '../api.ts';
import { navigate } from '../router.ts';
import { EmptyState, Loader } from './app.tsx';
import { Listed } from './list.tsx';
import { Button } from './ui/button.tsx';
import { Card } from './ui/card.tsx';
import { NativeSelect } from './ui/input.tsx';
import { Table, TBody, TD, TH, THead, TR } from './ui/misc.tsx';

interface Total { name: string; runs: number; hours: number; commits: number; checked: number; passed: number; tokens: number; costUsd: number; unpriced: number }
interface Work { kept: boolean; days: number; runs: number; people: Total[]; agents: Total[]; repositories: Total[]; bad: number }
const VIEWS = { people: 'By person', agents: 'By agent', repositories: 'By repository' } as const;

export function TeamWork() {
  const [days, setDays] = useState('30'), [view, setView] = useState<keyof typeof VIEWS>('people');
  const data = useApi<Work>(`team-work?days=${days}`);
  return (
    <Card className="mt-6 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3">
        <h2 className="min-w-40 flex-1 font-medium">Work done by coding agents</h2>
        <NativeSelect aria-label="Show agent work" className="w-auto" value={view} onChange={(e) => setView(e.target.value as keyof typeof VIEWS)}>{Object.entries(VIEWS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</NativeSelect>
        <NativeSelect aria-label="How far back" className="w-auto" value={days} onChange={(e) => setDays(e.target.value)}><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></NativeSelect>
      </div>
      <Loader loaded={data}>{(d) => d[view].length ? <>
        <Listed items={d[view]} text={(t) => t.name} label="agent work" size={10}>{(shown) => <Table>
          <THead><TR className="hover:bg-transparent"><TH>{VIEWS[view].slice(3).replace(/^./, (c) => c.toUpperCase())}</TH><TH className="text-right">Runs</TH><TH className="text-right">Hours</TH><TH className="text-right">Commits</TH><TH>Checks</TH><TH className="text-right">Cost</TH></TR></THead>
          <TBody>{shown.map((t) => <TR key={t.name}><TD className="break-words font-medium">{t.name}</TD><TD className="text-right tabular-nums">{t.runs}</TD><TD className="text-right tabular-nums">{t.hours}</TD><TD className="text-right tabular-nums">{t.commits}</TD>
            <TD>{t.checked ? `${t.passed} of ${t.checked} runs passed` : <span className="text-muted-foreground">None run</span>}</TD>
            <TD className="text-right tabular-nums">{t.unpriced === t.runs ? <span className="text-muted-foreground">Not reported</span> : `$${t.costUsd.toFixed(2)}`}</TD></TR>)}</TBody></Table>}</Listed>
        <p className="border-t px-5 py-3 text-xs text-muted-foreground">Commits are those the person made while an agent ran.{d.bad ? ` ${d.bad} lines could not be read and are left out.` : ''}{d.kept ? '' : ' New runs are not being recorded.'}</p>
      </> : d.kept ? <EmptyState icon={Bot} title="No agent work in this time">Runs are added as they end.</EmptyState>
        : <EmptyState icon={Bot} title="Agent work is not recorded for the company" action={<Button size="sm" variant="outline" onClick={() => navigate('/settings')}>Open settings</Button>}>Turn it on to see who worked with which agent, how the checks went and what it cost. What was said is never recorded.</EmptyState>}</Loader>
    </Card>
  );
}
