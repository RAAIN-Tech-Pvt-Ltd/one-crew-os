// The terminal inside the web app: the same pseudo-terminal the terminal page drives, in a drawer under every page.
// It stays connected while the person moves between pages; closing the drawer only hides it.
import { useEffect, useState } from 'react';
import { ExternalLink, Maximize2, Minimize2, RotateCcw, SquareTerminal, X } from 'lucide-react';
import { onHost } from '../api.ts';
import { Button } from './ui/button.tsx';
import { TerminalScreen } from './TerminalScreen.tsx';

const HEIGHT_KEY = 'onecrew.terminal.height';
const TOOL = 'grid size-7 cursor-pointer place-items-center rounded-md text-[#8b949e] hover:bg-white/10 hover:text-white';

export function TerminalDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 320);
  const [tall, setTall] = useState(false);
  const [status, setStatus] = useState('Connecting…');
  const [generation, setGeneration] = useState(0);
  const [confirm, setConfirm] = useState('');

  useEffect(() => { localStorage.setItem(HEIGHT_KEY, String(height)); }, [height]);

  const drag = (e: React.PointerEvent) => {
    const start = e.clientY, from = height;
    const move = (m: PointerEvent) => setHeight(Math.max(160, Math.min(window.innerHeight - 120, from + start - m.clientY)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <section hidden={!open} aria-label="Terminal" className="flex shrink-0 flex-col border-t border-black/40 bg-[#0b0f14] text-[#c9d1d9]" style={{ height: tall ? 'calc(100vh - 56px)' : height }}>
      <div role="separator" aria-orientation="horizontal" aria-label="Resize the terminal" onPointerDown={drag} className="h-1.5 shrink-0 cursor-ns-resize bg-[#161b22] hover:bg-primary/60" />
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/5 bg-[#11161d] px-3 text-xs">
        <SquareTerminal className="size-4 text-[#5eead4]" aria-hidden /><span className="font-medium text-[#e6edf3]">Terminal</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[#8b949e]"><span className={'size-1.5 shrink-0 rounded-full ' + (status === 'Connected' ? 'bg-[#3fb950]' : 'bg-[#d29922]')} aria-hidden /><span className="truncate">{status}</span></span>
        <div className="ml-auto flex items-center gap-0.5">
          {onHost ? null : <a href="/terminal" target="_blank" rel="noreferrer" title="Open the terminal in its own tab" aria-label="Open the terminal in its own tab" className={TOOL}><ExternalLink className="size-3.5" /></a>}
          {[
            { label: 'Reconnect the terminal', icon: RotateCcw, run: () => { setConfirm(''); setGeneration((g) => g + 1); } },
            { label: tall ? 'Restore the terminal height' : 'Make the terminal full height', icon: tall ? Minimize2 : Maximize2, run: () => setTall((t) => !t) },
            { label: 'Hide the terminal (Ctrl `)', icon: X, run: onClose },
          ].map((b) => <button key={b.label} type="button" title={b.label} aria-label={b.label} onClick={b.run} className={TOOL}><b.icon className="size-3.5" /></button>)}
        </div>
      </div>
      {/* The page around it has the menu, so this one draws only its content and its input. */}
      {confirm ? (
        <form method="post" action="/signin" className="grid min-h-0 flex-1 place-content-center justify-items-center gap-4 overflow-y-auto p-6 text-center">
          <input type="hidden" name="back" value={location.pathname + location.search} />
          <p className="max-w-md text-sm">{confirm}</p>
          <Button type="submit">Confirm with GitHub</Button>
        </form>
      ) : null}
      <TerminalScreen what="panel" again={generation} active={open && !confirm} onStatus={setStatus} onConfirm={setConfirm} {...(confirm ? { className: 'hidden' } : {})} />
    </section>
  );
}
