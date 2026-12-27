// One agent session beside the page: its conversation as it goes, what it asks for, and the next message. The server
// reads the transcript into parts; this draws them.
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRightLeft, ArrowDown, Bot, Brain, Check, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, FilePen, FileText, FolderSearch, Globe, LoaderCircle, Send, ShieldQuestion, SlidersHorizontal, Square, SquareTerminal, Trash2, Wrench, type LucideIcon } from 'lucide-react';
import { act, get, useApi } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { perform } from './app.tsx';
import { FormAction } from './forms.tsx';
import { Confirm } from './Confirm.tsx';
import { CopyButton, Markdown } from './Markdown.tsx';
import { SidePanel, usePanel } from './SidePanel.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Textarea } from './ui/input.tsx';
import { Switch } from './ui/misc.tsx';

interface Step { tool: string; given: string; sub?: boolean; edit?: string[]; ok?: boolean; ms?: number; output?: string[] }
interface Task { title: string; status: 'pending' | 'in_progress' | 'completed' }
type Entry =
  | { kind: 'you'; text: string } | { kind: 'said'; text: string } | { kind: 'aside'; text: string } | { kind: 'note'; text: string }
  | { kind: 'steps'; steps: Step[] } | { kind: 'plan'; tasks: Task[] } | { kind: 'thought'; text: string }
  | { kind: 'asked'; tool: string; given: string; lines: string[]; answer?: string }
  | { kind: 'check'; ok: boolean; text: string }
  | { kind: 'problem'; text: string; tool?: string }
  | { kind: 'changed'; text: string; flags: string[]; run?: string };
interface Log {
  id: string; title: string; provider: string; account: string; running: boolean; asks: 'tool' | 'hand-over' | null; entries: Entry[]; cut: boolean;
  ask?: { tool: string; detail: string; tier?: string }; set: { edits: boolean; model: string; effort: string; mode: string; allowed: string[] }; model?: string; full?: number; /** Said while it answers, and sent when the reply ends. */ waiting?: string[];
}

const NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };
const ICONS: [RegExp, LucideIcon][] = [[/^(bash|shell|exec|command|powershell)/i, SquareTerminal], [/^(edit|write|multiedit|patch|apply|notebookedit)/i, FilePen], [/^read/i, FileText], [/^(grep|glob|search|ls|list)/i, FolderSearch], [/^web/i, Globe], [/^(task|agent)/i, Bot]];
/** A tool of a connected server is named `mcp__server__tool` by the programs. */
const nameOf = (tool: string): string => tool.replace(/^mcp__(.+?)__(.+)$/, '$1.$2');
const took = (ms?: number): string => { const s = Math.round((ms ?? 0) / 1000); return s < 1 ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
const iconOf = (tool: string): LucideIcon => ICONS.find(([r]) => r.test(tool))?.[1] ?? Wrench;

/** What was typed and not sent, kept while the app is open, so closing the panel loses nothing. */
const drafts = new Map<string, string>();

/** The lines an edit took out and put in, always in view: it is what a reader looks for. */
function Edited({ s }: { s: Step }) {
  return <div className="overflow-hidden rounded-lg border text-xs"><p className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2 text-muted-foreground"><FilePen className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 flex-1 break-all">{s.given || s.tool}</span>{s.ok === false ? <span className="shrink-0 text-destructive">Failed</span> : null}</p>
    <pre tabIndex={0} aria-label={`What changed in ${s.given}`} className="overflow-x-auto py-1.5 font-mono leading-5">{s.edit!.map((l, i) => <span key={i} className={cn('block px-3', l.startsWith('+') ? 'bg-success/10 text-success' : l.startsWith('-') ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground')}>{l}</span>)}</pre>{s.ok === false && s.output?.length ? <Output s={s} /> : null}</div>;
}

/** What a step gave back, in the few lines that matter. */
function Output({ s }: { s: Step }) {
  return <pre tabIndex={0} aria-label={`What ${nameOf(s.tool)} ${s.given} gave back`} className={cn('overflow-x-auto whitespace-pre-wrap break-words border-l-2 pl-2.5 font-mono leading-5', s.ok === false ? 'border-destructive/50 text-destructive' : 'text-muted-foreground')}>{s.output!.join('\n')}</pre>;
}

const TASK: Record<Task['status'], [LucideIcon, string, string]> = { completed: [CircleCheck, 'text-success', 'Done'], in_progress: [CircleDot, 'text-primary', 'Being done'], pending: [CircleDashed, 'text-muted-foreground', 'To do'] };
/** The agent's own task list, as it stood last. */
function Plan({ tasks }: { tasks: Task[] }) {
  return (
    <section aria-label="The agent’s tasks" className="rounded-lg border px-3 py-2.5 text-xs">
      <p className="mb-1.5 text-muted-foreground">{tasks.filter((t) => t.status === 'completed').length} of {tasks.length} tasks done</p>
      <ul className="grid gap-1.5">{tasks.map((t, i) => { const [Icon, color, said] = TASK[t.status]; return <li key={i} className="flex items-start gap-2"><Icon className={cn('mt-0.5 size-3.5 shrink-0', color)} aria-hidden /><span className="sr-only">{said}: </span><span className={cn('min-w-0 break-words', t.status === 'completed' && 'text-muted-foreground', t.status === 'in_progress' && 'font-medium')}>{t.title}</span></li>; })}</ul>
    </section>
  );
}

function Thought({ text }: { text: string }) {
  return <details className="text-xs text-muted-foreground"><summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden"><Brain className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 truncate">Thought: {text.split('\n')[0]}</span></summary><p className="mt-1.5 whitespace-pre-wrap break-words border-l-2 pl-3">{text}</p></details>;
}

function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(nameOf(s.tool), (counts.get(nameOf(s.tool)) ?? 0) + 1);
  const last = steps.at(-1)!, failed = steps.filter((s) => s.ok === false).length;
  const Icon = live ? LoaderCircle : iconOf(last.tool);
  const said = steps.length === 1 || live ? `${nameOf(last.tool)} ${last.given}`.trim() : `${steps.length} steps: ${[...counts].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(', ')}`;
  return (
    <div className="overflow-hidden rounded-lg border bg-muted/30 text-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-muted-foreground hover:bg-muted/60">
        <Icon className={cn('size-3.5 shrink-0', live && 'animate-spin')} aria-hidden /><span className="min-w-0 flex-1 truncate">{said}</span>
        {failed ? <span className="shrink-0 text-destructive">{steps.length === 1 ? 'Failed' : `${failed} failed`}</span> : null}{steps.length === 1 && took(last.ms) ? <span className="shrink-0 tabular-nums">{took(last.ms)}</span> : null}
        {live && steps.length > 1 ? <span className="shrink-0 tabular-nums">{steps.length} steps</span> : null}<ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} aria-hidden />
      </button>
      {open ? <ul className="grid max-h-72 gap-1.5 overflow-y-auto border-t px-3 py-2.5">{steps.map((s, i) => { const I = iconOf(s.tool); return <li key={i} className={cn('flex items-start gap-2', s.sub && 'pl-5')}><I className={cn('mt-0.5 size-3.5 shrink-0', s.ok === false ? 'text-destructive' : 'text-muted-foreground')} aria-hidden /><div className="grid min-w-0 flex-1 gap-1"><span className="break-words"><span className="font-medium">{nameOf(s.tool)}</span> <span className="font-mono text-muted-foreground">{s.given}</span>{s.ok === false ? <span className="text-destructive"> failed</span> : null}{took(s.ms) ? <span className="text-muted-foreground"> · {took(s.ms)}</span> : null}</span>{s.output?.length ? <Output s={s} /> : null}</div></li>; })}</ul> : null}
    </div>
  );
}

function Aside({ text }: { text: string }) {
  const rows = text.split('\n').length;
  if (rows <= 3) return <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{text}</pre>;
  return <details className="rounded-lg border bg-muted/30 text-xs"><summary className="cursor-pointer px-3 py-2 text-muted-foreground">Output, {rows} lines</summary><pre tabIndex={0} className="max-h-72 overflow-auto border-t px-3 py-2.5 font-mono text-muted-foreground">{text}</pre></details>;
}

const ANSWERS: Record<string, string> = { 'nobody,': 'Nobody answered', yes: 'Allowed', always: 'Allowed for this session', no: 'Refused', cancel: 'Refused, and stopped', modify: 'Refused; it was asked for another way' };

export function Part({ e, live, onAllow }: { e: Entry; live: boolean; onAllow?: (tool: string) => void }) {
  if (e.kind === 'you') return <div className="ml-10 justify-self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm text-primary-foreground"><span className="sr-only">You: </span>{e.text}</div>;
  if (e.kind === 'said') return <div className="group relative min-w-0"><Markdown text={e.text} />{live ? null : <CopyButton text={e.text} label="Copy this reply" className="absolute -top-1.5 right-0 border bg-card opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100" />}</div>;
  if (e.kind === 'steps') {
    const edits = e.steps.filter((s) => s.edit?.length), rest = e.steps.filter((s) => !s.edit?.length);
    return <div className="grid min-w-0 gap-3">{rest.length ? <Steps steps={rest} live={live} /> : null}{edits.map((s, i) => <Edited key={i} s={s} />)}</div>;
  }
  if (e.kind === 'plan') return <Plan tasks={e.tasks} />;
  if (e.kind === 'thought') return <Thought text={e.text} />;
  if (e.kind === 'aside') return <Aside text={e.text} />;
  if (e.kind === 'note') return <p className="text-xs text-muted-foreground">{e.text}</p>;
  if (e.kind === 'check') return <p className={cn('flex items-start gap-2 text-xs', e.ok ? 'text-success' : 'text-destructive')}>{e.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <CircleX className="mt-0.5 size-3.5 shrink-0" aria-hidden />}<span className="min-w-0 break-words">Tests {e.ok ? 'passed' : 'failed'}: <code className="font-mono">{e.text}</code></span></p>;
  if (e.kind === 'asked') return <p className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldQuestion className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="min-w-0 break-words">{e.answer ? ANSWERS[e.answer.split(' ')[0]!] ?? e.answer : 'Asked'}: {e.tool} <code className="font-mono">{e.given}</code></span></p>;
  if (e.kind === 'changed') return <div className="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs"><FilePen className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden /><div className="grid min-w-0 gap-0.5 break-words"><span>Changed {e.text}</span>{e.flags.map((f) => <span key={f} className="text-warning">{f}</span>)}</div></div>;
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><CircleAlert className="size-4 shrink-0" aria-hidden /><span className="min-w-0 flex-1 break-words">{e.text}</span>{e.tool && onAllow ? <Button size="sm" variant="outline" onClick={() => onAllow(e.tool!)}>Allow {e.tool} and ask again</Button> : null}</div>;
}
/** A poll brings new objects with the same words; only the parts that changed are drawn again. */
const Drawn = memo(Part, (a, b) => a.live === b.live && a.onAllow === b.onAllow && JSON.stringify(a.e) === JSON.stringify(b.e));

export function SessionPanel({ id, full, setFull, onClose }: { id: string; full: boolean; setFull: (f: boolean) => void; onClose: () => void }) {
  const [log, setLog] = useState<Log>();
  const [error, setError] = useState('');
  const [text, setText] = useState(() => drafts.get(id) ?? '');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [down, setDown] = useState(true);
  const [allow, setAllow] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const panel = usePanel();
  const accounts = useApi<{ accounts: { id: string; name: string; signedOut: boolean }[] }>('agent-accounts');
  const others = (accounts.data?.accounts ?? []).filter((a) => a.id !== log?.account);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const again = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => { if (text) drafts.set(id, text); else drafts.delete(id); }, [id, text]);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let wait = 5000;
      try {
        const l = await get<Log>(`session-log?id=${encodeURIComponent(id)}`);
        if (!live) return;
        setLog(l);
        setError('');
        if (l.running) wait = 1000;
      } catch (e) { if (!live) return; setError((e as Error).message); }
      timer = setTimeout(() => void read(), wait);
    };
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [id, tick]);
  // The newest words stay in view unless the person scrolled up to read.
  useLayoutEffect(() => { const b = box.current; if (b && down) b.scrollTop = b.scrollHeight; }, [log, down]);
  useLayoutEffect(() => { const f = field.current; if (!f) return; f.style.height = 'auto'; f.style.height = `${Math.min(240, f.scrollHeight + 2)}px`; }, [text]);

  const run = async (does: () => Promise<{ said?: string } | void>): Promise<boolean> => { setBusy(true); const ok = await perform(does, again); setBusy(false); return ok; };
  const say = async (request: string) => { if (!request.trim() || busy) return; setDown(true); if (await run(() => act('session-say', { id, request }))) setText(''); };
  const answer = (given: 'yes' | 'no' | 'always' | 'modify') => run(async () => { await act('approve', { session: id, answer: given, whole: true, confirm: true }); return { said: ANSWERS[given]! }; });
  const onAllow = useCallback((tool: string) => setAllow(tool), []);

  const entries = log?.entries ?? [];
  const lastAsk = entries.findLastIndex((e) => e.kind === 'you');
  const name = log?.title && log.title !== 'new session' ? log.title : `Session ${id}`;
  const agent = log ? NAMES[log.provider] ?? log.provider : 'The agent';
  return (
    <SidePanel label="Agent session" icon={Bot} title={name} widthKey="onecrew.session.width" start={620} full={full} setFull={setFull} onClose={onClose}
      about={log ? <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><span>{agent} · {log.account}{log.model ? ` · ${log.model}` : ''}</span><Badge variant={log.asks ? 'warning' : log.running ? 'success' : 'secondary'}>{log.asks ? 'Waits for you' : log.running ? 'Working' : 'Ready'}</Badge>{log.full !== undefined ? <span>{log.full}% of its context used</span> : null}</span> : 'Reading'}
      actions={log ? <>
        <FormAction action="session-set" extra={{ id }} label={<span className="max-sm:sr-only">Settings</span>} icon={SlidersHorizontal} variant="ghost" size="sm" title="This session" submit="Save" onDone={again} description="Used from the next message on." fields={[
          { name: 'model', label: 'Model', value: log.set.model, required: true, hint: 'auto picks one for each kind of work; default is the account\'s own; or a model\'s name' },
          ...(log.provider === 'gemini' ? [] : [{ name: 'effort', label: 'Thinking', kind: 'select' as const, value: log.set.effort, options: [{ value: 'default', label: 'As the model decides' }, { value: 'low', label: 'Low: quickest' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High: most careful' }] }]),
          { name: 'mode', label: 'A task that suits another agent better', kind: 'select', value: log.set.mode, options: [{ value: 'ask', label: 'Ask me first' }, { value: 'auto', label: 'Hand it over' }, { value: 'pinned', label: 'Stay with this agent' }] },
        ]} />
        {others.length ? <FormAction action="session-move" extra={{ id }} label={<span className="max-sm:sr-only">Switch agent</span>} icon={ArrowRightLeft} variant="ghost" size="sm" title="Carry on with another agent" submit="Carry on" onDone={(r) => { if (r.id) panel.open({ kind: 'session', id: r.id }); }} description="The conversation goes along with your next message. This session stays as it is."
          fields={[{ name: 'account', label: 'Agent', kind: 'select', required: true, options: others.map((a) => ({ value: a.id, label: `${a.name}${a.signedOut ? ' (not signed in)' : ''}` })) }]} /> : null}
        <Button variant="ghost" size="icon-sm" aria-label="Delete this session" disabled={log.running} onClick={() => setRemoving(true)}><Trash2 /></Button>
      </> : null}>
      <div className="relative min-h-0 flex-1">
        <div ref={box} role="log" aria-label="Conversation" aria-busy={log?.running === true} tabIndex={0} className="h-full overflow-y-auto outline-none" onScroll={(e) => { const b = e.currentTarget; setDown(b.scrollHeight - b.scrollTop - b.clientHeight < 60); }}>
          <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4 px-5 py-5">
            {error ? <p role="alert" className="flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><CircleAlert className="size-4 shrink-0" aria-hidden /><span className="flex-1">{error}</span><Button size="sm" variant="outline" onClick={again}>Try again</Button></p> : null}
            {!log && !error ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Reading the conversation</p> : null}
            {log?.cut ? <p className="text-center text-xs text-muted-foreground">The start of this conversation is not shown. The terminal has all of it.</p> : null}
            {log && !entries.length ? <p className="py-10 text-center text-sm text-muted-foreground">Nothing said yet. Tell {agent} what to do.</p> : null}
            {entries.map((e, i) => <Drawn key={i} e={e} live={log!.running && i === entries.length - 1} {...(!log!.running && i > lastAsk ? { onAllow } : {})} />)}
            {log?.waiting?.map((w, i) => <div key={`w${i}`} className="ml-10 justify-self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-sm border border-dashed px-4 py-2.5 text-sm text-muted-foreground"><span className="block text-xs">{log.running ? 'Sent when this reply ends' : 'Goes with your next message'}</span>{w}</div>)}
            {log?.running && !log.ask && entries.at(-1)?.kind !== 'steps' ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Working</p> : null}
          </div>
        </div>
        {down ? null : <Button size="sm" variant="secondary" className="absolute bottom-3 left-1/2 -translate-x-1/2 border shadow-md" onClick={() => setDown(true)}><ArrowDown />Latest</Button>}
      </div>
      <div className="border-t bg-card"><div className="mx-auto grid w-full max-w-3xl gap-3 px-5 py-4">
        {log?.ask ? (
          <div role="alert" className="grid gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
            <p className="flex items-center gap-2 font-medium"><ShieldQuestion className="size-4 shrink-0 text-warning" aria-hidden />{agent} asks to use {log.ask.tool}{log.ask.tier ? <Badge variant={log.ask.tier === 'high' ? 'destructive' : 'warning'}>{log.ask.tier} risk</Badge> : null}</p>
            {log.ask.detail ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-card p-2 font-mono text-xs">{log.ask.detail}</pre> : null}
            <Why entries={entries} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void answer('yes')}><Check />Allow</Button>
              {log.ask.tier === 'high' ? null : <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer('always')}>Always</Button>}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer('no')}>Refuse</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer('modify')}>Another way</Button>
            </div>
          </div>
        ) : null}
        {log?.asks === 'hand-over' ? <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-info/10 p-3 text-sm"><span className="min-w-40 flex-1">It offers to hand this task to another agent.</span>
          <Button size="sm" disabled={busy} onClick={() => void say('yes')}>Hand it over</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void say('no')}>Keep it here</Button></div> : null}
        <form className="rounded-xl border bg-background focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30" onSubmit={(e) => { e.preventDefault(); void say(text); }}>
          <Textarea ref={field} aria-label="Your message" rows={2} placeholder={log?.running ? 'Write the next message; it is sent when this reply ends' : `Tell ${agent} what to do next`} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void say(text); } }} className="min-h-14 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0" />
          <div className="flex items-center gap-3 px-3 pb-2.5">
            <label className="flex items-center gap-2 text-xs text-muted-foreground"><Switch aria-label="It may edit files" checked={log?.set.edits === true} disabled={!log || busy} onCheckedChange={(edits) => void run(() => act('session-set', { id, edits }))} />{log?.set.edits ? 'May edit files' : 'Reads only'}</label>
            <span className="ml-auto text-xs text-muted-foreground max-sm:hidden">Enter sends, Shift+Enter starts a new line</span>
            {log?.running && text.trim() ? <Button type="submit" size="sm" disabled={busy}><Send />Send next</Button> : null}
            {log?.running ? <Button size="sm" variant="outline" onClick={() => void perform(async () => { await act('stop', { names: [`agent:${id}`], confirm: true }); return { said: 'Stopped' }; }, again)}><Square />Stop</Button>
              : <Button type="submit" size="sm" disabled={busy || !log || !text.trim()}><Send />Send</Button>}
          </div>
        </form>
      </div></div>
      {allow ? <Confirm title={`Allow ${allow}?`} body={`This session can then use ${allow} without asking again, and your last message is sent again.`} button="Allow and ask again" onConfirm={() => perform(() => act('session-allow', { id, tool: allow, confirm: true }), again)} onClose={() => setAllow(undefined)} /> : null}
      {removing ? <Confirm title="Delete this session?" body={`OneCrew OS forgets "${name}" and what it kept of the conversation. ${agent} keeps its own record of it.`} button="Delete" destructive onConfirm={async () => { const ok = await perform(() => act('session-delete', { id, confirm: true })); if (ok) { drafts.delete(id); onClose(); } return ok; }} onClose={() => setRemoving(false)} /> : null}
    </SidePanel>
  );
}

/** What onecrew says about the request that waits: its risk, and what could be done instead. */
function Why({ entries }: { entries: Entry[] }) {
  const e = entries.findLast((x) => x.kind === 'asked' && x.answer === undefined);
  return e?.kind === 'asked' && e.lines.length ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Details</summary><pre className="mt-1 whitespace-pre-wrap break-words font-sans">{e.lines.join('\n')}</pre></details> : null;
}
