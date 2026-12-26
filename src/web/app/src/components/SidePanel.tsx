// The panel beside a page: the company chat, or an agent session. It slides in from the right and stays open while the
// person works in the page or moves to another one; its edge resizes it, and it can fill the space beside the side menu.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Maximize2, Minimize2, X, type LucideIcon } from 'lucide-react';
import { Button } from './ui/button.tsx';
import { cn } from '../lib/utils.ts';

export type Panel = { kind: 'chat'; /** What to begin with, and the assistant to put it to. */ ask?: string; as?: string } | { kind: 'session'; id: string } | null;
export const PanelContext = createContext<{ panel: Panel; open: (p: Panel) => void }>({ panel: null, open: () => undefined });
export const usePanel = () => useContext(PanelContext);

const MIN = 340, STEP = 24;
/** The page keeps at least a third of the window, so it stays readable beside the panel. */
const most = (): number => Math.max(MIN, Math.round(window.innerWidth * 0.62));
const clamp = (w: number): number => Math.min(most(), Math.max(MIN, w));

export function SidePanel({ label, icon: Icon, title, about, actions, widthKey, start, full, setFull, onClose, children }: {
  label: string; icon: LucideIcon; title: ReactNode; about?: ReactNode; actions?: ReactNode; /** Where its width is kept in this browser. */ widthKey: string; start: number;
  full: boolean; setFull: (f: boolean) => void; onClose: () => void; children: ReactNode;
}) {
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(widthKey)) || start));
  const [dragging, setDragging] = useState(false);
  const stop = useRef<() => void>(undefined);
  useEffect(() => { localStorage.setItem(widthKey, String(width)); }, [width, widthKey]);
  useEffect(() => {
    const fit = () => setWidth((w) => clamp(w));
    window.addEventListener('resize', fit);
    return () => { window.removeEventListener('resize', fit); stop.current?.(); };
  }, []);
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    const from = e.clientX, was = width;
    const move = (m: PointerEvent) => setWidth(clamp(was + from - m.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); setDragging(false); stop.current = undefined; };
    stop.current = up;
    setDragging(true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const size = (e: React.KeyboardEvent) => { if (e.key === 'ArrowLeft') setWidth((w) => clamp(w + STEP)); if (e.key === 'ArrowRight') setWidth((w) => clamp(w - STEP)); };
  return (
    <aside aria-label={label} style={full ? undefined : { ['--panel' as string]: `${width}px` }}
      className={cn('slide-in relative flex min-h-0 min-w-0 flex-col bg-card', full ? 'flex-1' : 'w-(--panel) shrink-0 border-l max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:max-w-full max-lg:shadow-2xl max-md:w-full', dragging && 'select-none')}>
      {full ? null : <div role="separator" tabIndex={0} aria-orientation="vertical" aria-valuemin={MIN} aria-valuemax={most()} aria-valuenow={width} aria-label={`Resize: ${label}`} onPointerDown={drag} onKeyDown={size} onDoubleClick={() => setWidth(clamp(start))}
        className={cn('absolute inset-y-0 left-0 z-10 w-2 -translate-x-1/2 cursor-ew-resize touch-none hover:bg-primary/50 focus-visible:bg-primary/50 max-md:hidden', dragging && 'bg-primary/50')} />}
      <header className="flex items-start gap-1 border-b px-5 py-3.5">
        <div className="mr-2 grid min-w-0 flex-1 gap-0.5">
          <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold"><Icon className="size-4 shrink-0 text-primary" aria-hidden /><span className="truncate">{title}</span></h2>
          {about ? <div className="text-xs text-muted-foreground">{about}</div> : null}
        </div>
        {actions}
        <Button variant="ghost" size="icon-sm" className={full ? undefined : 'max-md:hidden'} aria-pressed={full} aria-label={full ? 'Shrink the panel' : 'Make the panel fill the page'} onClick={() => setFull(!full)}>{full ? <Minimize2 /> : <Maximize2 />}</Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Close: ${label}`} onClick={onClose}><X /></Button>
      </header>
      {children}
    </aside>
  );
}
