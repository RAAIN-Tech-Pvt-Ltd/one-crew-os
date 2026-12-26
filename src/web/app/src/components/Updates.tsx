// The version this product runs, a newer one, and the way there: the same as onecrew upgrade, on a computer and a server.
import { useEffect, useState } from 'react';
import { Download, RotateCw, Undo2 } from 'lucide-react';
import type { UpdateView } from '../../../../core/update/job.ts';
import { act, onHost, useApi, when } from '../api.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Notice, perform } from './app.tsx';

export function Updates() {
  const { data: v, error, reload } = useApi<UpdateView>('update');
  const [sure, setSure] = useState<'apply' | 'back'>();
  const [moving, setMoving] = useState(false);
  const running = moving || v?.job?.state === 'running';
  // While it restarts nothing answers for a moment, so it is asked again until it does.
  useEffect(() => { if (!running) return; const t = setInterval(reload, 1500); return () => clearInterval(t); }, [running, reload]);
  useEffect(() => { if (moving && v?.job && v.job.state !== 'running') { setMoving(false); if (v.job.state === 'done') location.reload(); } }, [moving, v]);
  if (!v) return error && !moving ? <p className="text-sm text-muted-foreground">{error}</p> : null;
  const next = v.newer[0], to = sure === 'back' ? v.back : next?.version;
  const go = (): void => { const back = sure === 'back'; setSure(undefined); void perform(() => act(back ? 'update-back' : 'update-apply', { confirm: true, ...(back ? {} : { version: to }) }), () => { setMoving(true); reload(); }); };
  return (
    <Card id="version">
      <CardHeader><CardTitle>Version</CardTitle><CardDescription>{next ? `${next.version} is available. This is ${v.version}.` : v.checkedAt ? `${v.version} is the newest version.` : `This is ${v.version}. Newer versions were not looked for yet.`}{v.checkedAt ? ` Checked ${when(v.checkedAt)}.` : ''}</CardDescription></CardHeader>
      <CardContent className="grid gap-4 pt-3">
        {running ? <p role="status" className="flex items-center gap-2 text-sm"><RotateCw className="size-4 animate-spin" aria-hidden />{error ? 'Restarting. This page carries on by itself.' : `${v.job?.step ?? 'Starting'}…`}</p> : null}
        {!running && v.job && (v.job.state === 'failed' || v.job.state === 'went-back') ? <Notice>{v.job.step}</Notice> : null}
        {v.problem ? <p className="text-sm text-muted-foreground">The last check failed: {v.problem}.</p> : null}
        {next?.notes ? <details open className="text-sm"><summary className="cursor-pointer font-medium">What is new in {next.version}</summary><p className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap text-muted-foreground">{next.notes}</p></details> : null}
        {next && !v.installed.canApply ? <p className="text-sm">{v.installed.why} Run <code className="font-mono">{v.installed.command}</code></p> : null}
        <div className="flex flex-wrap gap-2">
          {next && v.installed.canApply ? <Button disabled={running} onClick={() => setSure('apply')}><Download />Update to {next.version}</Button> : null}
          <Button variant="outline" disabled={running} onClick={() => void perform(() => act('update-check', {}), reload)}><RotateCw />Check now</Button>
          {v.back ? <Button variant="outline" disabled={running} onClick={() => setSure('back')}><Undo2 />Go back to {v.back}</Button> : null}
        </div>
      </CardContent>
      <Dialog open={sure !== undefined} onOpenChange={(o) => { if (!o) setSure(undefined); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{sure === 'back' ? 'Go back' : 'Update'} to {to}?</DialogTitle>
            <DialogDescription>{onHost ? 'The server restarts for everyone, and jobs running on it now are stopped.' : 'OneCrew OS restarts. Projects you started keep running, and files you changed are not overwritten.'} If {to} does not start, {v.version} is put back.</DialogDescription></DialogHeader>
          <DialogFooter><Button variant="outline" onClick={() => setSure(undefined)}>Cancel</Button><Button onClick={go}>{sure === 'back' ? 'Go back' : 'Update'}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
