// One agent session beside the page: its conversation as it goes, what it asks for, and the next message. The server
// reads the transcript into parts; this draws them.
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Bot, Check, ChevronRight, CircleAlert, CircleCheck, CircleX, FilePen, FileText, FolderSearch, Globe, LoaderCircle, Send, ShieldQuestion, SlidersHorizontal, Square, SquareTerminal, Trash2, Wrench, type LucideIcon } from 'lucide-react';
import { act, get } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { perform } from './app.tsx';
import { FormAction } from './forms.tsx';
import { Confirm } from './Confirm.tsx';
import { CopyButton, Markdown } from './Markdown.tsx';
import { SidePanel } from './SidePanel.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Textarea } from './ui/input.tsx';
import { Switch } from './ui/misc.tsx';

interface Step { tool: string; given: string; sub?: boolean }
type Entry =
  | { kind: 'you'; text: string } | { kind: 'said'; text: string } | { kind: 'aside'; text: string } | { kind: 'note'; text: string }
  | { kind: 'steps'; steps: Step[] }
  | { kind: 'asked'; tool: string; given: string; lines: string[]; answer?: string }
  | { kind: 'check'; ok: boolean; text: string }
  | { kind: 'problem'; text: string; tool?: string }
  | { kind: 'changed'; text: string; flags: string[]; run?: string };
interface Log {
  id: string; title: string; provider: string; account: string; running: boolean; asks: 'tool' | 'hand-over' | null; entries: Entry[]; cut: boolean;
  ask?: { tool: string; detail: string; tier?: string }; set: { edits: boolean; model: string; effort: string; mode: string; allowed: string[] }; model?: string; full?: number;
}

const NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };
const ICONS: [RegExp, LucideIcon][] = [[/^(bash|shell|exec|command|powershell)/i, SquareTerminal], [/^(edit|write|multiedit|patch|apply|notebookedit)/i, FilePen], [/^read/i, FileText], [/^(grep|glob|search|ls|list)/i, FolderSearch], [/^web/i, Globe], [/^(task|agent)/i, Bot]];
const iconOf = (tool: string): LucideIcon => ICONS.find(([r]) => r.test(tool))?.[1] ?? Wrench;

/** What was typed and not sent, kept while the app is open, so closing the panel loses nothing. */
const drafts = new Map<string, string>();

function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(s.tool, (counts.get(s.tool) ?? 0) + 1);
  const last = steps.at(-1)!;
  const Icon = live ? LoaderCircle : iconOf(last.tool);
  const said = steps.length === 1 || live ? `${last.tool} ${last.given}`.trim() : `${steps.length} steps: ${[...counts].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(', ')}`;
  return (
    <div className="overflow-hidden rounded-lg border bg-muted/30 text-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-muted-foreground hover:bg-muted/60">
        <Icon className={cn('size-3.5 shrink-0', live && 'animate-spin')} aria-hidden /><span className="min-w-0 flex-1 truncate">{said}</span>
        {live && steps.length > 1 ? <span className="shrink-0 tabular-nums">{steps.length} steps</span> : null}<ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} aria-hidden />
      </button>
      {open ? <ul className="grid max-h-72 gap-1.5 overflow-y-auto border-t px-3 py-2.5">{steps.map((s, i) => { const I = iconOf(s.tool); return <li key={i} className={cn('flex items-start gap-2', s.sub && 'pl-5')}><I className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 break-words"><span className="font-medium">{s.tool}</span> <span className="font-mono text-muted-foreground">{s.given}</span></span></li>; })}</ul> : null}
    </div>
  );
}

function Aside({ text }: { text: string }) {
  const rows = text.split('\n').length;
  if (rows <= 3) return <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{text}</pre>;
  return <details className="rounded-lg border bg-muted/30 text-xs"><summary className="cursor-pointer px-3 py-2 text-muted-foreground">Output, {rows} lines</summary><pre tabIndex={0} className="max-h-72 overflow-auto border-t px-3 py-2.5 font-mono text-muted-foreground">{text}</pre></details>;
}

const ANSWERS: Record<string, string> = { yes: 'Allowed', always: 'Allowed for this session', no: 'Refused', cancel: 'Refused, and stopped', modify: 'Refused; it was asked for another way' };

function Part({ e, live, onAllow }: { e: Entry; live: boolean; onAllow?: (tool: string) => void }) {
  if (e.kind === 'you') return <div className="ml-10 justify-self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm text-primary-foreground"><span className="sr-only">You: </span>{e.text}</div>;
  if (e.kind === 'said') return <div className="group relative min-w-0"><Markdown text={e.text} />{live ? null : <CopyButton text={e.text} label="Copy this reply" className="absolute -top-1.5 right-0 border bg-card opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100" />}</div>;
  if (e.kind === 'steps') return <Steps steps={e.steps} live={live} />;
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
  const say = async (request: string) => { if (!request.trim() || busy || log?.running) return; setDown(true); if (await run(() => act('session-say', { id, request }))) setText(''); };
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
          <Textarea ref={field} aria-label="Your message" rows={2} placeholder={log?.running ? 'Write the next message; send it when this reply ends' : `Tell ${agent} what to do next`} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void say(text); } }} className="min-h-14 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0" />
          <div className="flex items-center gap-3 px-3 pb-2.5">
            <label className="flex items-center gap-2 text-xs text-muted-foreground"><Switch aria-label="It may edit files" checked={log?.set.edits === true} disabled={!log || busy} onCheckedChange={(edits) => void run(() => act('session-set', { id, edits }))} />{log?.set.edits ? 'May edit files' : 'Reads only'}</label>
            <span className="ml-auto text-xs text-muted-foreground max-sm:hidden">Enter sends, Shift+Enter starts a new line</span>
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
