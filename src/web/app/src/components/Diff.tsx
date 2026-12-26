// What changed in a file or a commit, read when it is opened: added lines green, removed lines red.
import { useEffect, useState } from 'react';
import { get } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Dialog, DialogTitle, SheetContent } from './ui/dialog.tsx';

const lineTone = (l: string): string => (/^\+(?!\+\+ )/.test(l) ? 'text-[#7ee2a8]' : /^-(?!-- )/.test(l) ? 'text-[#ff9d94]' : l.startsWith('@@') ? 'text-[#8ab4f8]' : '');

/** `from` is the endpoint that answers with the diff. */
export function Diff({ from }: { from: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let open = true;
    void get<{ diff: string; truncated?: boolean }>(from).then((d) => (d.diff || 'Nothing changed in it.') + (d.truncated ? '\n(cut short here)' : ''), (e: Error) => 'Not read: ' + e.message).then((t) => { if (open) setText(t); });
    return () => { open = false; };
  }, [from]);
  if (text === null) return <p className="text-sm text-muted-foreground" role="status">Loading…</p>;
  return <pre tabIndex={0} aria-label="What changed" className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-[#0b0f14] p-3 font-mono text-xs leading-relaxed text-[#d6dde6]">
    {text.split('\n').map((l, i) => <span key={i} className={cn('block min-h-4', lineTone(l))}>{l}</span>)}</pre>;
}

export const DiffSheet = ({ title, from, onClose }: { title: string; from: string; onClose: () => void }) => (
  <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}><SheetContent className="max-w-3xl" aria-describedby={undefined}>
    <DialogTitle className="break-words pr-6 text-lg font-semibold">{title}</DialogTitle><Diff from={from} /></SheetContent></Dialog>
);
