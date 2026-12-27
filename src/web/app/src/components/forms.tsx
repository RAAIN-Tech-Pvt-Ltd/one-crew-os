// A button that opens a form and sends it as one action: how every page takes what the terminal takes as words.
import { useId, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { LoaderCircle, Plus, type LucideIcon } from 'lucide-react';
import { act, can } from '../api.ts';
import { fromLabels, fromPaths, Tree, type Node } from './Tree.tsx';
import { When } from './When.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Field, Input, NativeSelect, Textarea } from './ui/input.tsx';

export type Values = Record<string, string | boolean | string[]>;
type Option = string | { value: string; label: string };
export interface FormField {
  name: string;
  label: string;
  hint?: string;
  /** `checks` is a list of choices to tick; `check` is one yes or no. */
  kind?: 'text' | 'email' | 'date' | 'number' | 'password' | 'area' | 'select' | 'check' | 'checks' | 'tree' | 'when';
  /** The kind, or the hint, where it follows from what else is filled in. */
  kindOf?: (v: Values) => 'text' | 'select' | 'tree';
  hintOf?: (v: Values) => string | undefined;
  /** For a tree: its folders. Without them the choices are read as paths. */
  nodes?: readonly Node[];
  /** For a schedule: whose clock it goes by, and whether it may be left to run only when somebody asks. */
  zone?: string;
  manual?: boolean;
  once?: boolean;
  options?: readonly Option[] | ((v: Values) => readonly Option[]);
  required?: boolean;
  value?: string | boolean | string[];
  placeholder?: string;
  /** Shown only while this is true of what was filled in; a hidden field is neither asked nor sent. */
  when?: (v: Values) => boolean;
}
export interface Reply { said?: string; lines?: string[]; id?: string }

export interface FormActionProps {
  /** The action it sends, and what is sent beside the fields. */
  action: string;
  extra?: Record<string, unknown>;
  confirm?: boolean;
  label: ReactNode;
  title: string;
  description?: ReactNode;
  /** What to do elsewhere first, step by step, above the fields. */
  steps?: readonly ReactNode[];
  submit: string;
  fields: readonly FormField[];
  onDone?: (reply: Reply) => void;
  icon?: LucideIcon;
  variant?: 'default' | 'outline' | 'ghost';
  size?: 'default' | 'sm';
}

const optionOf = (o: Option) => (typeof o === 'string' ? { value: o, label: o } : o);
function startOf(f: FormField): Values[string] {
  if (f.value !== undefined) return f.value;
  if (f.kind === 'check') return false;
  if (f.kind === 'checks') return [];
  if (f.kind === 'when') return 'weekdays 09:00';
  return f.kind === 'select' && Array.isArray(f.options) && f.options.length ? optionOf(f.options[0]!).value : '';
}
const filled = (v: Values[string] | undefined): boolean => (typeof v === 'string' ? v.trim() !== '' : Array.isArray(v) ? v.length > 0 : v === true);

/** A field with its choices as they are for what is filled in now. */
type Settled = Omit<FormField, 'options' | 'kindOf' | 'hintOf'> & { options?: readonly Option[] };
function Control({ f, id, value, set }: { f: Settled; id: string; value: Values[string]; set: (v: Values[string]) => void }) {
  const [find, setFind] = useState('');
  if (f.kind === 'check') {
    return (
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={value === true} onChange={(e) => set(e.target.checked)} />
        <span>{f.label}{f.hint ? <span className="block text-xs text-muted-foreground">{f.hint}</span> : null}</span>
      </label>
    );
  }
  if (f.kind === 'checks') {
    const on = value as string[], long = (f.options?.length ?? 0) > 8;
    return (
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{f.label}</legend>
        {long ? <Input type="search" className="mb-2" placeholder="Search" aria-label={`Search ${f.label}`} value={find} onChange={(e) => setFind(e.target.value)} /> : null}
        <div className="relative grid max-h-52 gap-1.5 overflow-y-auto">{f.options?.map(optionOf).filter((o) => !find || o.label.toLowerCase().includes(find.toLowerCase())).map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={on.includes(o.value)} onChange={(e) => set(e.target.checked ? [...on, o.value] : on.filter((x) => x !== o.value))} />{o.label}
          </label>))}</div>
        {f.hint ? <p className="mt-2 text-xs text-muted-foreground">{f.hint}</p> : null}
      </fieldset>
    );
  }
  if (f.kind === 'when') return <When id={id} label={f.label} value={String(value)} onChange={set} {...(f.zone ? { zone: f.zone } : {})} {...(f.manual ? { manual: true } : {})} {...(f.once ? { once: true } : {})} {...(f.hint ? { hint: f.hint } : {})} />;
  if (f.kind === 'tree') {
    const all = (f.options ?? []).map(optionOf), nodes = f.nodes ?? (all.some((o) => o.label !== o.value) ? fromLabels(all) : fromPaths(all.map((o) => o.value)));
    return (
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-sm font-medium">{f.label}</legend>
        <Tree nodes={nodes} label={f.label} value={String(value)} onSelect={(id) => set(!f.required && id === value ? '' : id)} className="max-h-64 content-start overflow-y-auto rounded-lg border p-2" />
        <p className="text-xs text-muted-foreground" aria-live="polite">{value ? `Chosen: ${nodes.find((n) => n.id === value)?.name ?? String(value)}` : f.required ? 'Choose one' : 'None chosen'}{f.hint ? `. ${f.hint}` : ''}</p>
      </fieldset>
    );
  }
  const input = f.kind === 'area' ? <Textarea id={id} value={String(value)} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />
    : f.kind === 'select' ? <NativeSelect id={id} value={String(value)} onChange={(e) => set(e.target.value)}>{f.options?.map(optionOf).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</NativeSelect>
      : <Input id={id} type={f.kind ?? 'text'} autoComplete={f.kind === 'password' ? 'new-password' : undefined} value={String(value)} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />;
  return <Field label={f.required || f.kind === 'select' ? f.label : `${f.label} (optional)`} htmlFor={id} {...(f.hint ? { hint: f.hint } : {})}>{input}</Field>;
}

function FormDialog({ p, onClose }: { p: FormActionProps; onClose: () => void }) {
  // The form is as it was when opened: what the page reads again meanwhile does not change what is being filled in.
  const [form] = useState(p);
  const [values, setValues] = useState<Values>(() => Object.fromEntries(form.fields.map((f) => [f.name, startOf(f)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reply, setReply] = useState<Reply | null>(null);
  const base = useId();
  const shown = form.fields.filter((f) => !f.when || f.when(values)).map((f): Settled => { const { options, kindOf, hintOf, ...rest } = f, now = typeof options === 'function' ? options(values) : options, hint = hintOf?.(values) ?? rest.hint; return { ...rest, ...(kindOf ? { kind: kindOf(values) } : {}), ...(hint ? { hint } : {}), ...(now ? { options: now } : {}) }; });
  /** A choice that no longer stands, because another field changed, is the first one again. */
  const valueOf = (f: Settled): Values[string] => { const v = values[f.name]!; return f.kind === 'select' && f.options?.length && !f.options.some((o) => optionOf(o).value === v) ? optionOf(f.options[0]!).value : v; };
  const ready = shown.every((f) => !f.required || filled(valueOf(f)));
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const sent = Object.fromEntries(shown.map((f) => [f.name, valueOf(f)]));
      const r = (await act<Reply>(form.action, { ...sent, ...form.extra, ...(form.confirm ? { confirm: true } : {}) })) ?? {};
      if (r.lines?.length) { setReply(r); return; }
      toast.success(r.said || 'Done');
      onClose();
      p.onDone?.(r);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  // What it said stays until it is read; the page behind is read again on closing, which may take this button away.
  const close = () => { if (busy) return; onClose(); if (reply) p.onDone?.(reply); };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{reply ? reply.said ?? 'Done' : form.title}</DialogTitle>
          <DialogDescription>{reply ? 'What it did, and what is left:' : form.description ?? ''}</DialogDescription>
        </DialogHeader>
        {reply ? <>
          <pre tabIndex={0} aria-label="What it did" className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/50 p-3 text-xs">{reply.lines!.join('\n').trim()}</pre>
          <DialogFooter><Button onClick={close}>Close</Button></DialogFooter>
        </> : (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void submit(); }}>
            {form.steps ? <ol className="list-decimal space-y-2 pl-5 text-sm [&_a]:underline">{form.steps.map((s, i) => <li key={i}>{s}</li>)}</ol> : null}
            {shown.map((f) => <Control key={f.name} f={f} id={`${base}-${f.name}`} value={valueOf(f)} set={(v) => setValues((all) => ({ ...all, [f.name]: v }))} />)}
            {error ? <p role="alert" className="whitespace-pre-wrap break-words rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button type="submit" disabled={busy || !ready}>{busy ? <LoaderCircle className="animate-spin" /> : null}{busy ? 'Working' : form.submit}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function FormAction(p: FormActionProps) {
  const [open, setOpen] = useState(false);
  const Icon = p.icon ?? Plus;
  if (!can(p.action)) return null;
  return <><Button variant={p.variant ?? 'outline'} size={p.size ?? 'default'} onClick={() => setOpen(true)}><Icon />{p.label}</Button>{open ? <FormDialog p={p} onClose={() => setOpen(false)} /> : null}</>;
}

/** Who is acting, where the server does not take it from the GitHub sign-in. */
export const byField = (signInRequired: boolean | undefined): FormField[] => (signInRequired ? [] : [{ name: 'by', label: 'Your employee id', hint: 'Or me, for the employee your GitHub sign-in belongs to', required: true }]);
