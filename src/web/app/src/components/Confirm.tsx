import { useState } from 'react';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';

/** Asks before an action that stops something or speaks for the person; the action runs only on the button press. */
export function Confirm({ title, body, button, destructive, onConfirm, onClose }: { title: string; body: string; button: string; destructive?: boolean; onConfirm: () => Promise<boolean>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{body}</DialogDescription></DialogHeader>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant={destructive ? 'destructive' : 'default'} disabled={busy} onClick={async () => { setBusy(true); if (await onConfirm()) onClose(); setBusy(false); }}>{button}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
