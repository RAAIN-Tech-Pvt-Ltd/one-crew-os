// Settings: the workspace settings `config` changes in the terminal, one field each, and per-project settings.
import { useState } from 'react';
import { Save, Settings as SettingsIcon } from 'lucide-react';
import { act, can, onHost, useApi } from '../api.ts';
import { CompanyRecords } from '../components/CompanyRecords.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { SignIns } from '../components/SignIns.tsx';
import { Updates } from '../components/Updates.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Field, Input, Label, NativeSelect, Textarea } from '../components/ui/input.tsx';
import { Listed } from '../components/list.tsx';
import { Loader, PageHeader, perform } from '../components/app.tsx';

const shown = (v: unknown) => v === undefined || v === null ? '' : Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v);
const words = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

function Row({ name, value, onSaved }: { name: string; value: string; onSaved: () => void }) {
  const [v, setV] = useState(value);
  const [busy, setBusy] = useState(false);
  const changed = v !== value;
  return (
    <div className="grid items-center gap-2 border-b py-4 last:border-0 sm:grid-cols-[220px_1fr_auto]">
      <div><Label htmlFor={'set-' + name}>{words(name)}</Label><p className="mt-1 font-mono text-xs text-muted-foreground">{name}</p></div>
      <Input id={'set-' + name} value={v} onChange={(e) => setV(e.target.value)} autoComplete="off" placeholder="Not set" />
      <Button variant={changed ? 'default' : 'outline'} size="sm" disabled={!changed || busy} onClick={async () => { setBusy(true); await perform(() => act('settings-set', { key: name, value: v }), onSaved); setBusy(false); }}><Save />Save</Button>
    </div>
  );
}

interface Company { key: string; group: string; label: string; about: string; kind: 'text' | 'choice' | 'lines' | 'amount'; options?: { value: string; label: string }[]; value: string; placeholder?: string; unit?: string; /** Names to tick instead of typing. */ known?: string[]; /** One line for each thing the setting is about, with the value it has when nobody changed it. */ rows?: { key: string; label: string; about: string; value: string; usual: string; options?: { value: string; label: string }[] }[] }

function CompanyRow({ s, mayChange, by, onSaved }: { s: Company; mayChange: boolean; /** Who changes it, where the company asks for a name. */ by?: string; onSaved: () => void }) {
  const [v, setV] = useState(s.value), [busy, setBusy] = useState(false), id = `company-${s.key}`, changed = v !== s.value;
  // A list of names with a value each is kept as one `name value` to a line; an empty one takes the usual value.
  const lines = Object.fromEntries(v.split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return [l.slice(0, i), l.slice(i + 1)]; })) as Record<string, string>, picked = v.split('\n').filter(Boolean);
  const put = (k: string, value: string): void => setV(Object.entries({ ...lines, [k]: value }).filter(([, x]) => x !== '').map(([n, x]) => `${n} ${x}`).join('\n'));
  const save = async () => { setBusy(true); await perform(() => act('company-setting', { key: s.key, value: v, confirm: true, ...(by ? { by } : {}) }), onSaved); setBusy(false); };
  return (
    <div className="grid items-start gap-2 border-b py-4 last:border-0 sm:grid-cols-[260px_1fr_auto]">
      <div><Label htmlFor={id}>{s.label}</Label><p className="mt-1 text-xs text-muted-foreground">{s.about}</p></div>
      {s.rows ? <div className="divide-y rounded-lg border" role="group" aria-label={s.label}>{s.rows.map((r) => { const now = lines[r.key] ?? '', rid = `${id}-${r.key}`; return (
        <div key={r.key} className="flex flex-wrap items-center gap-3 px-3 py-2.5"><div className="min-w-40 flex-1"><Label htmlFor={rid}>{r.label}</Label><p className="text-xs text-muted-foreground">{r.about}</p></div>
          {r.options ? <NativeSelect id={rid} className="w-48" value={now} disabled={!mayChange} onChange={(e) => put(r.key, e.target.value)}><option value="">Usual: {r.usual}</option>{r.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</NativeSelect>
            : <div className="flex w-48 items-center gap-2"><span className="text-sm text-muted-foreground" aria-hidden>{s.unit}</span><Input id={rid} type="number" min={0} step="any" value={now} disabled={!mayChange} placeholder={`Usual: ${r.usual}`} onChange={(e) => put(r.key, e.target.value)} /></div>}</div>); })}</div>
        : s.known?.length ? <div className="grid gap-2"><div role="group" aria-label={s.label} className="grid max-h-64 gap-1.5 overflow-y-auto rounded-lg border p-3 text-sm">{[...new Set([...picked, ...s.known])].map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-primary" disabled={!mayChange} checked={picked.includes(k)} onChange={(e) => setV((e.target.checked ? [...picked, k] : picked.filter((x) => x !== k)).join('\n'))} />{k}{picked[0] === k ? <span className="text-xs text-muted-foreground">new issues go here</span> : null}</label>)}</div></div>
        : s.kind === 'choice' ? <NativeSelect id={id} value={v} disabled={!mayChange} onChange={(e) => setV(e.target.value)}>{s.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</NativeSelect>
        : s.kind === 'lines' ? <Textarea id={id} value={v} disabled={!mayChange} rows={3} placeholder={s.placeholder} onChange={(e) => setV(e.target.value)} />
          : <Input id={id} value={v} disabled={!mayChange} autoComplete="off" placeholder={s.placeholder ?? 'Not set'} onChange={(e) => setV(e.target.value)} />}
      {mayChange ? <Button variant={changed ? 'default' : 'outline'} size="sm" disabled={!changed || busy} aria-label={`Save: ${s.label}`} onClick={() => void save()}><Save />Save</Button> : null}
    </div>
  );
}

/** What everyone in the company works under: the same list on the server and on each computer. */
function CompanySettings() {
  const data = useApi<{ settings: Company[]; mayChange: boolean; asksWho: boolean; signInRequired: boolean }>('company-settings');
  const [by, setBy] = useState('');
  return <Loader loaded={data}>{(d) => {
    const ask = !onHost && d.asksWho && !d.signInRequired;
    return <div className="grid gap-6">
      {!d.mayChange ? <p className="text-sm text-muted-foreground">Company owners and system administrators change these.</p> : null}
      {ask ? <Field label="Your employee id" htmlFor="settings-by" hint="Or me, for the employee your GitHub sign-in belongs to. Recorded with a change to the company's settings"><Input id="settings-by" className="max-w-xs" value={by} onChange={(e) => setBy(e.target.value)} /></Field> : null}
      <PageTabs small param="part" label="Company settings" tabs={[...new Set(d.settings.map((s) => s.group))].map((g) => ({ id: g.toLowerCase(), label: g, content: () => <Card><CardHeader><CardTitle>{g}</CardTitle><CardDescription>{g === 'Company' ? 'For everyone, on every computer and on the server.' : g === 'People' ? 'How people are recognized and added.' : 'What the company\'s assistants read and spend.'}</CardDescription></CardHeader>
        <CardContent className="pt-3">{d.settings.filter((s) => s.group === g).map((s) => <CompanyRow key={s.key + s.value} s={s} mayChange={d.mayChange} {...(ask && by.trim() ? { by: by.trim() } : {})} onSaved={data.reload} />)}</CardContent></Card> }))} />
    </div>;
  }}</Loader>;
}

export function SettingsPage() {
  return (
    <>
      <PageHeader icon={SettingsIcon} title="General" description={onHost ? 'The company\'s settings. What is only yours, such as your agents and keys, is set in OneCrew OS on your own computer and wins there.' : 'The company\'s settings, and the ones of this computer only.'} />
      <div className="mb-6 empty:hidden"><CompanyRecords /></div>
      <PageTabs label="Kinds of setting" tabs={[
        { id: 'company', label: 'Company', content: () => <CompanySettings /> },
        { id: 'computer', label: 'This computer', show: !onHost, content: () => <ComputerSettings /> },
        { id: 'sign-ins', label: 'Your sign-ins', show: onHost && can('sign-out-others'), content: () => <SignIns /> },
        { id: 'version', label: 'Version', show: can('update-check'), content: () => <Updates /> },
      ]} />
    </>
  );
}

function ComputerSettings() {
  const data = useApi<{ settings: Record<string, unknown>; keys: string[] }>('settings');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return (
    <>
      <Loader loaded={data}>{({ settings, keys }) => {
        const per = ['reloadKeys', 'startOptions'].flatMap((f) => Object.entries((settings[f] as Record<string, unknown>) || {}).map(([p, v]) => [`${f}.${p}`, shown(v)] as const));
        return <div className="grid gap-6">
          <Card><CardHeader><CardTitle>This computer</CardTitle><CardDescription>Yours alone, the same as onecrew config. An empty value clears a setting.</CardDescription></CardHeader>
            <CardContent className="pt-3"><Listed items={keys.filter((k) => !k.includes('<'))} text={(k) => `${k} ${words(k)}`} label="settings" size={100} loose>{(some) => some.map((k) => <Row key={k + shown(settings[k])} name={k} value={shown(settings[k])} onSaved={data.reload} />)}</Listed></CardContent></Card>
          <Card><CardHeader><CardTitle>Per project</CardTitle><CardDescription>reloadKeys.&lt;project&gt; takes the reload keys; startOptions.&lt;project&gt; takes extra start arguments.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 pt-3">
              {per.length ? <div>{per.map(([k, v]) => <Row key={k + v} name={k} value={v} onSaved={data.reload} />)}</div> : null}
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
                <Field label="Setting" htmlFor="new-key"><Input id="new-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="reloadKeys.web" /></Field>
                <Field label="Value" htmlFor="new-value"><Input id="new-value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="r,R" /></Field>
                <Button disabled={!key.trim()} onClick={() => void perform(() => act('settings-set', { key, value }), () => { setKey(''); setValue(''); data.reload(); })}><Save />Save</Button>
              </div>
            </CardContent></Card>
        </div>;
      }}</Loader>
    </>
  );
}
