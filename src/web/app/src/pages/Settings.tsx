// Settings: the workspace settings `config` changes in the terminal, one field each, and per-project settings.
import { useState } from 'react';
import { Save, Settings as SettingsIcon } from 'lucide-react';
import { act, useApi } from '../api.ts';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Field, Input, Label } from '../components/ui/input.tsx';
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

export function SettingsPage() {
  const data = useApi<{ settings: Record<string, unknown>; keys: string[] }>('settings');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return (
    <>
      <PageHeader icon={SettingsIcon} title="Settings" description="The same workspace settings config changes in the terminal. An empty value clears a setting." />
      <Loader loaded={data}>{({ settings, keys }) => {
        const per = ['reloadKeys', 'startOptions'].flatMap((f) => Object.entries((settings[f] as Record<string, unknown>) || {}).map(([p, v]) => [`${f}.${p}`, shown(v)] as const));
        return <div className="grid gap-6">
          <Card><CardHeader><CardTitle>Workspace</CardTitle><CardDescription>Saved to this workspace's configuration.</CardDescription></CardHeader>
            <CardContent className="pt-3">{keys.filter((k) => !k.includes('<')).map((k) => <Row key={k + shown(settings[k])} name={k} value={shown(settings[k])} onSaved={data.reload} />)}</CardContent></Card>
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
