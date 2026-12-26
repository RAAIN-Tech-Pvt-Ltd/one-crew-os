// Models: which model each kind of work uses, in the order they are tried, where each list came from, and what a request would use.
import { useState } from 'react';
import { ArrowRight, Pencil, Route, Search } from 'lucide-react';
import { act, get, useApi } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, Label, NativeSelect } from '../components/ui/input.tsx';
import { Switch } from '../components/ui/misc.tsx';
import { Loader, Notice, PageHeader, perform } from '../components/app.tsx';
import { Confirm } from '../components/Confirm.tsx';

interface RouteRow { route: string; provider: string; model: string | null; effort: string | null; account: string | null; cost: string | null; warning?: string }
interface Row { key: string; what: string; source: 'yours' | 'project' | 'automatic'; why: string; routes: RouteRow[] }
interface Phase { phase: string; what: string; retryCap?: number; maxTier?: string }
interface Data {
  rows: Row[]; kinds: string[]; tiers: string[]; providers: string[]; presets: { name: string; what: string }[]; mode: string; askSmallModel: boolean;
  freeModels: { filter: string; shipped: unknown[]; yours: { provider: string; model: string; hosting: string }[] }; phases: Phase[];
}
interface Step { step: string; kind: { kind: string; why: string; source: string }; route?: { provider: string; account: string; model: string | null; effort: string | null; cost: string | null; why: string }; passed: { route: string; why: string }[]; stopped?: string }

const NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };
const FROM: Record<Row['source'], string> = { yours: 'Your list', project: 'Project list', automatic: 'Automatic' };
const MODES: [string, string][] = [['ask', 'Ask before a task goes to another agent'], ['auto', 'Send it and come back without asking'], ['pinned', 'Stay on the agent the session started with']];

/** What a list says, written once per entry: `any` stands for several agents, so it shows several rows. */
const written = (row: Row): string => (row.source === 'automatic' ? '' : [...new Set(row.routes.map((r) => r.route))].join(', '));

function EditList({ row, data, onClose, onDone }: { row: Row; data: Data; onClose: () => void; onDone: () => void }) {
  const [routes, setRoutes] = useState(written(row));
  const [shared, setShared] = useState(row.source === 'project');
  const [busy, setBusy] = useState(false);
  const run = async (name: string, body: Record<string, unknown>) => { setBusy(true); if (await perform(() => act(name, { kind: row.key, ...body, ...(shared ? { shared: true, confirm: true } : {}) }), onDone)) onClose(); setBusy(false); };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>Models for {row.key}</DialogTitle><DialogDescription>{row.what}. The first one that can run now does the work; the next takes over when it cannot.</DialogDescription></DialogHeader>
        <div className="grid gap-4">
          <Field label="In this order" htmlFor="routes" hint="agent:size:effort, such as claude:heavy:high. A model name works in place of the size, and @account names one account."><Input id="routes" value={routes} onChange={(e) => setRoutes(e.target.value)} autoComplete="off" spellCheck={false} placeholder="claude:heavy, codex:heavy" /></Field>
          <div className="grid gap-2"><p className="text-xs text-muted-foreground">Add to the end</p>
            <div className="flex flex-wrap gap-2">{data.providers.flatMap((p) => data.tiers.map((t) => <Button key={p + t} size="sm" variant="outline" onClick={() => setRoutes((r) => [r.trim().replace(/,$/, ''), `${p}:${t}`].filter(Boolean).join(', '))}>{NAMES[p] ?? p} {t}</Button>))}</div></div>
          <div className="flex items-center gap-3"><Switch id="shared" checked={shared} onCheckedChange={setShared} /><Label htmlFor="shared">Change the project's list</Label></div>
          {shared ? <Notice>This edits .onecrew/standards.json, which everyone on the project gets once it is committed. Your own list still wins for you.</Notice> : null}
        </div>
        <DialogFooter>{row.source !== 'automatic' ? <Button variant="ghost" disabled={busy} onClick={() => void run('models-reset', {})}>Clear the list</Button> : null}<Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy || !routes.trim()} onClick={() => void run('models-prefer', { routes })}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Explain({ kinds }: { kinds: string[] }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState('');
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [error, setError] = useState('');
  const ask = async () => {
    setError('');
    const q = /^W-\d+$/i.test(text.trim()) ? `item=${encodeURIComponent(text.trim().toUpperCase())}` : `request=${encodeURIComponent(text)}${kind ? `&kind=${kind}` : ''}`;
    try { setSteps((await get<{ steps: Step[] }>('models-explain?' + q)).steps); } catch (e) { setSteps(null); setError((e as Error).message); }
  };
  return (
    <Card><CardHeader><CardTitle>Try a request</CardTitle><CardDescription>See which model it would use and why. Nothing is started and no model is asked.</CardDescription></CardHeader>
      <CardContent className="grid gap-4 pt-3">
        <form className="grid items-end gap-3 sm:grid-cols-[1fr_160px_auto]" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <Field label="A request, or a work item such as W-12" htmlFor="explain"><Input id="explain" value={text} onChange={(e) => setText(e.target.value)} placeholder="Plan the move to PostgreSQL" /></Field>
          <Field label="Kind" htmlFor="explain-kind"><NativeSelect id="explain-kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">From its words</option>{kinds.map((k) => <option key={k}>{k}</option>)}</NativeSelect></Field>
          <Button type="submit" disabled={!text.trim()}><Search />Explain</Button>
        </form>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {steps ? <ul aria-label="What would run" className="divide-y rounded-lg border">{steps.map((s, i) => (
          <li key={i} className="grid gap-1.5 p-3 text-sm">
            <p className="font-medium">{s.step}</p>
            <p className="flex flex-wrap items-center gap-2"><Badge>{s.kind.kind}</Badge><ArrowRight className="size-4 text-muted-foreground" aria-hidden />{s.route ? <><span>{NAMES[s.route.provider] ?? s.route.provider} {s.route.model ?? 'default model'}{s.route.effort ? `, ${s.route.effort} effort` : ''}</span><span className="text-muted-foreground">on {s.route.account}{s.route.cost ? `, ${s.route.cost} cost` : ''}</span></> : <span className="text-destructive">{s.stopped}</span>}</p>
            {s.route ? <p className="text-xs text-muted-foreground">{s.route.why}</p> : null}
            {s.passed.map((p) => <p key={p.route} className="text-xs text-muted-foreground">Passed over {p.route}: {p.why}</p>)}
          </li>))}</ul> : null}
      </CardContent></Card>
  );
}

function PhaseRow({ p, tiers, onSaved }: { p: Phase; tiers: string[]; onSaved: () => void }) {
  const [retries, setRetries] = useState(p.retryCap === undefined ? '' : String(p.retryCap));
  const [tier, setTier] = useState(p.maxTier ?? '');
  const changed = retries !== (p.retryCap === undefined ? '' : String(p.retryCap)) || tier !== (p.maxTier ?? '');
  return (
    <div className="grid items-center gap-2 border-b py-3 last:border-0 sm:grid-cols-[1fr_120px_150px_auto]">
      <div><p className="text-sm font-medium capitalize">{p.phase}</p><p className="text-xs text-muted-foreground">{p.what}</p></div>
      <Input aria-label={`Retries for ${p.phase}`} inputMode="numeric" value={retries} onChange={(e) => setRetries(e.target.value)} placeholder="Any retries" />
      <NativeSelect aria-label={`Largest model for ${p.phase}`} value={tier} onChange={(e) => setTier(e.target.value)}><option value="">Any size</option>{tiers.map((t) => <option key={t} value={t}>Up to {t}</option>)}</NativeSelect>
      <Button size="sm" variant={changed ? 'default' : 'outline'} disabled={!changed} onClick={() => void perform(() => act('phase-budget', { phase: p.phase, retries, maxTier: tier }), onSaved)}>Save</Button>
    </div>
  );
}

export function ModelsPage() {
  const data = useApi<Data>('models');
  const [edit, setEdit] = useState<Row | null>(null);
  const [preset, setPreset] = useState<{ name: string; provider?: string } | null>(null);
  return (
    <>
      <PageHeader icon={Route} title="Models" description="Which model each kind of work uses. The first one in a list that can run does the work." />
      <Loader loaded={data}>{(d) => <div className="grid gap-6">
        <Card><CardHeader><CardTitle>Start from a preset</CardTitle><CardDescription>Sets a list for every kind of work at once. Change any of them after.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 pt-3 @2xl:grid-cols-3">{d.presets.map((p) => (
            <div key={p.name} className="flex flex-col gap-3 rounded-lg border p-4"><p className="font-medium capitalize">{p.name}</p><p className="flex-1 text-sm text-muted-foreground">{p.what.replace(/^./, (c) => c.toUpperCase())}.</p>
              <div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => setPreset({ name: p.name })}>All my agents</Button>{d.providers.length > 1 ? d.providers.map((a) => <Button key={a} size="sm" variant="outline" aria-label={`Use ${p.name} with ${NAMES[a] ?? a} only`} onClick={() => setPreset({ name: p.name, provider: a })}>{NAMES[a] ?? a}</Button>) : null}</div></div>))}</CardContent></Card>
        <Card><CardHeader><CardTitle>By kind of work</CardTitle><CardDescription>Your list wins over the project's. With neither, each agent uses its own model of the size the work needs.</CardDescription></CardHeader>
          <CardContent className="pt-3"><ul aria-label="Kinds of work" className="divide-y">{d.rows.map((r) => (
            <li key={r.key} className="grid gap-2 py-4 sm:grid-cols-[200px_1fr_auto] sm:gap-4">
              <div><p className="font-medium">{r.key}</p><p className="text-xs text-muted-foreground">{r.what}</p><Badge className="mt-2" variant={r.source === 'yours' ? 'default' : r.source === 'project' ? 'info' : 'secondary'} title={r.why}>{FROM[r.source]}</Badge></div>
              {r.routes.length ? <ol className="grid content-start gap-1.5 text-sm">{r.routes.map((x, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2"><span className="w-4 text-xs tabular-nums text-muted-foreground">{i + 1}</span><span className={cn(x.warning?.startsWith('never') && 'text-muted-foreground line-through')}>{NAMES[x.provider] ?? x.provider} {x.model ?? 'default model'}</span><span className="text-xs text-muted-foreground">{[x.effort && `${x.effort} effort`, x.cost && `${x.cost} cost`, x.account && `on ${x.account}`].filter(Boolean).join(', ')}</span>{x.warning ? <span className="w-full pl-6 text-xs text-warning">{x.warning}</span> : null}</li>))}</ol>
                : <p className="text-sm text-muted-foreground">Each agent's own default</p>}
              <Button size="sm" variant="outline" className="w-fit" aria-label={`Change the models for ${r.key}`} onClick={() => setEdit(r)}><Pencil />Change</Button>
            </li>))}</ul></CardContent></Card>
        <Explain kinds={d.kinds} />
        <div className="grid items-start gap-6 @3xl:grid-cols-2">
          <Card><CardHeader><CardTitle>Deck sessions</CardTitle><CardDescription>What happens when a task in a session suits another agent. One session can differ: /mode in its tab.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 pt-3">
              <Field label="When a task suits another agent" htmlFor="mode"><NativeSelect id="mode" value={d.mode} onChange={(e) => void perform(() => act('models-mode', { mode: e.target.value }), data.reload)}>{MODES.map(([m, t]) => <option key={m} value={m}>{t}</option>)}</NativeSelect></Field>
              <div className="flex items-start gap-3"><Switch id="ask-kind" checked={d.askSmallModel} onCheckedChange={(on) => void perform(() => act('models-kinds', { on }), data.reload)} /><div className="grid gap-1"><Label htmlFor="ask-kind">Ask a small model what a request is</Label><p className="text-xs text-muted-foreground">Only when its words do not say. Under 1,000 tokens, counted in your usage.</p></div></div>
            </CardContent></Card>
          <Card><CardHeader><CardTitle>Free models</CardTitle><CardDescription>Which free OpenCode models may be used when your accounts reach their limit.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 pt-3">
              <Field label="Allowed" htmlFor="free"><NativeSelect id="free" value={d.freeModels.filter} onChange={(e) => void perform(() => act('free-models-filter', { filter: e.target.value }), data.reload)}><option value="eu-us">Only trusted models hosted in the EU or the US</option><option value="all">Any free model</option></NativeSelect></Field>
              <p className="text-xs text-muted-foreground">{d.freeModels.shipped.length + d.freeModels.yours.length ? `Trusted: ${d.freeModels.yours.map((m) => `${m.provider}:${m.model} (${m.hosting})`).join(', ')}` : 'No model is on the trusted list yet.'} Add one in the terminal with its source: usage free-models --trust.</p>
            </CardContent></Card>
        </div>
        <Card><CardHeader><CardTitle>Limits by phase</CardTitle><CardDescription>How often a failed step is tried again, and the largest model it may use.</CardDescription></CardHeader>
          <CardContent className="pt-3">{d.phases.map((p) => <PhaseRow key={p.phase + p.retryCap + p.maxTier} p={p} tiers={d.tiers} onSaved={data.reload} />)}</CardContent></Card>
      </div>}</Loader>
      {edit && data.data ? <EditList row={edit} data={data.data} onClose={() => setEdit(null)} onDone={data.reload} /> : null}
      {preset ? <Confirm title={`Use the ${preset.name} preset?`} body={`It replaces your own list for every kind of work${preset.provider ? `, with ${NAMES[preset.provider] ?? preset.provider} only` : ''}. The project's lists stay as they are.`} button="Use it"
        onConfirm={() => perform(() => act('models-preset', { preset: preset.name, ...(preset.provider ? { providers: [preset.provider] } : {}), confirm: true }), data.reload)} onClose={() => setPreset(null)} /> : null}
    </>
  );
}
