// Setup: the same questions `onecrew setup` asks in the terminal, one at a time, answered here. The steps live in the core;
// this page only shows the question and sends the answer, so a setup begun in the terminal can be carried on here and back.
import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Play, Send, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { act, get } from '../api.ts';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Input } from '../components/ui/input.tsx';
import { LoadingState, Notice, PageHeader } from '../components/app.tsx';
import { navigate } from '../router.ts';

interface Question { seq: number; key: string; text: string; kind: 'choice' | 'yesno' | 'text'; options?: { value: string; label: string }[]; fallback?: string }
interface View { status: 'idle' | 'running' | 'waiting' | 'done' | 'cancelled' | 'failed'; lines: string[]; question?: Question; root?: string; error?: string }

/** The question without how a terminal takes the answer: `(Enter = none)`, `(y/n, Enter = yes)`, `type a number`. */
export const asked = (q: Question): string => (q.kind === 'choice' && /^\s*type a number/i.test(q.text) ? 'Choose one' : q.text.replace(/\s*\((?:y\/n, )?Enter[^()]*\)\s*:?\s*$/, '').trim());

export function SetupPage() {
  const [view, setView] = useState<View | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLPreElement>(null);

  useEffect(() => { get<View>('setup').then(setView, (e: Error) => setError(e.message)); }, []);
  // Setup is working between questions (it looks things up): read again until it asks or ends.
  useEffect(() => {
    if (view?.status !== 'running') return;
    const t = setInterval(() => { get<View>('setup').then(setView, () => undefined); }, 1000);
    return () => clearInterval(t);
  }, [view?.status]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [view?.lines.length]);
  useEffect(() => { setTyped(''); }, [view?.question?.seq]);

  const send = async (name: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const next = await act<View | undefined>(name, body);
      // The answer is the new state; if it is not (an older server), read the state again. The page itself shows what came of it.
      setView(next?.status ? next : await get<View>('setup'));
    } catch (e) { toast.error('Not done', { description: (e as Error).message }); } finally { setBusy(false); }
  };

  if (error) return <Notice>{error}</Notice>;
  if (!view) return <LoadingState />;
  const q = view.question;
  const active = view.status === 'running' || view.status === 'waiting';

  return (
    <>
      <PageHeader icon={Sparkles} title="Setup" description="The same setup the terminal runs, one question at a time. Nothing is written until the last step asks you to save." />
      {!active ? (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>{view.status === 'done' ? 'Setup is saved' : view.status === 'cancelled' ? 'Setup was left' : view.status === 'failed' ? 'Setup stopped' : 'Set up this workspace'}</CardTitle>
            <CardDescription>
              {view.status === 'done' ? `Saved for ${view.root ?? 'this workspace'}. Run setup again any time: what is already set is kept unless you choose to change it.`
                : view.status === 'failed' ? view.error
                : view.status === 'cancelled' ? 'Nothing was saved. The answers you gave are kept, so the next run can carry on from them, here or in the terminal.'
                : 'Pick what you are setting up. You can stop at any question.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3 pt-3">
            <Button disabled={busy} onClick={() => void send('setup-start', { scope: 'repository' })}><Play />Just this repository</Button>
            <Button variant="outline" disabled={busy} onClick={() => void send('setup-start', { scope: 'company' })}><Play />A whole company</Button>
            {view.status === 'done' ? <Button variant="ghost" onClick={() => navigate('/projects')}><CircleCheck />Open Projects</Button> : null}
          </CardContent>
        </Card>
      ) : null}

      {view.lines.length ? <pre ref={log} aria-label="Setup so far" className="mb-6 max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-xl border bg-muted/50 p-4 font-mono text-xs leading-relaxed">{view.lines.join('\n')}</pre> : null}

      {active ? (
        <Card>
          <CardHeader><CardTitle className="whitespace-pre-wrap text-base">{q ? asked(q) : 'Working…'}</CardTitle>{q?.kind === 'text' && q.fallback ? <CardDescription>Leave it empty for: {q.fallback}</CardDescription> : null}</CardHeader>
          <CardContent className="grid gap-3 pt-3">
            {q?.kind === 'choice' ? <div className="grid gap-2">{q.options!.map((o) => (
              <Button key={o.value} variant={o.value === q.fallback ? 'default' : 'outline'} className="h-auto justify-start whitespace-normal py-2 text-left" disabled={busy} onClick={() => void send('setup-answer', { answer: o.value, seq: q.seq })}>{o.value}) {o.label}</Button>
            ))}</div> : null}
            {q?.kind === 'yesno' ? <div className="flex gap-2">
              <Button disabled={busy} variant={q.fallback === 'y' ? 'default' : 'outline'} onClick={() => void send('setup-answer', { answer: 'y', seq: q.seq })}>Yes</Button>
              <Button disabled={busy} variant={q.fallback === 'n' ? 'default' : 'outline'} onClick={() => void send('setup-answer', { answer: 'n', seq: q.seq })}>No</Button>
            </div> : null}
            {q?.kind === 'text' ? <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send('setup-answer', { answer: typed, seq: q.seq }); }}>
              <Input aria-label="Your answer" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus placeholder="Type your answer" />
              <Button type="submit" disabled={busy}><Send />{typed.trim() ? 'Answer' : 'Use default'}</Button>
            </form> : null}
            <div><Button variant="ghost" size="sm" disabled={busy} onClick={() => void send('setup-cancel', {})}><X />Leave setup</Button></div>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
