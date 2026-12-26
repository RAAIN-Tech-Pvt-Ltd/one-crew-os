// Company records that are still in a product's repository, and the button that moves them to the company's own. Shown only
// on a computer, and only while there is something to do.
import { useState } from 'react';
import { FolderInput } from 'lucide-react';
import { act, can, useApi } from '../api.ts';
import { Confirm } from './Confirm.tsx';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';
import { Notice, perform } from './app.tsx';

interface Records { folder: string; apart: boolean; missing?: string; left: string[]; differ: string[]; database: boolean }

function Left() {
  const data = useApi<Records>('company-records'), [asking, setAsking] = useState(false), d = data.data;
  if (d?.missing) return <Notice>The company repository {d.missing} is not on this computer, so the company&apos;s records are saved in this product instead. Clone it there, or choose another folder in Setup.</Notice>;
  if (!d || (!d.left.length && !d.database)) return null;
  return (
    <Card>
      <CardHeader><div className="flex flex-wrap items-start gap-3"><FolderInput className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
        <div className="min-w-48 flex-1"><CardTitle>Company records are in this product</CardTitle>
          <CardDescription>People, departments and company settings belong in the company repository, where every product shares them and this product&apos;s readers do not see them.</CardDescription></div>
        <Button size="sm" disabled={d.differ.length > 0} onClick={() => setAsking(true)}>Move to the company repository</Button></div></CardHeader>
      <CardContent className="grid gap-3 pt-3 text-sm">
        {d.differ.length ? <Notice>The company repository already has another version of {d.differ.join(', ')}. Keep one of the two copies of each, then move the rest.</Notice> : null}
        <ul aria-label="Records to move" className="grid gap-1 font-mono text-xs text-muted-foreground">{d.left.map((p) => <li key={p} className="break-all">{p}</li>)}{d.database ? <li className="font-sans">Hours, leave and workflow runs kept on this computer</li> : null}</ul>
        <p className="break-all text-xs text-muted-foreground">To: {d.folder}</p>
      </CardContent>
      {asking ? <Confirm title="Move these to the company repository?" body="They are written there first and then taken out of this product. Nothing is committed: look at the change in both repositories, then commit it." button="Move" onConfirm={() => perform(() => act('company-records-move', { confirm: true }), data.reload)} onClose={() => setAsking(false)} /> : null}
    </Card>
  );
}

export const CompanyRecords = () => (can('company-records-move') ? <Left /> : null);
