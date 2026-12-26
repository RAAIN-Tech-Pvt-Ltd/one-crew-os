// One terminal of the server, drawn here: the whole onecrew screen, or on a company server one named program such as an
// agent's own sign-in. Keys go back in the order they were typed.
import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { token } from '../api.ts';

const THEME = { background: '#0b0f14', foreground: '#d6dde6', cursor: '#5eead4', selectionBackground: '#22a3c055' };

export function TerminalScreen({ what, again = 0, active = true, onStatus, onEnded, onConfirm, className }: { /** Which named terminal; the main screen when absent. */ what?: string; /** Changed to connect again. */ again?: number; active?: boolean; onStatus: (s: string) => void; onEnded?: (said: string) => void; /** The server wants to know first that it is still this person. */ onConfirm?: (said: string) => void; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | null>(null);
  const tell = useRef({ onStatus, onEnded, onConfirm });
  tell.current = { onStatus, onEnded, onConfirm };

  useEffect(() => {
    if (!box.current) return;
    const query = what ? `?for=${encodeURIComponent(what)}` : '';
    const term = new Terminal({ fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, theme: THEME, scrollback: 5000 });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.open(box.current);
    fit.current = fitter;
    let queue = Promise.resolve();
    let closed = false;
    const send = (to: string, body: unknown) => {
      queue = queue.then(async () => {
        await fetch('/api/terminal/' + to + query, { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': await token() }, body: JSON.stringify(body) });
      }).catch(() => tell.current.onStatus('The connection to onecrew was lost.'));
    };
    const resize = () => { try { fitter.fit(); send('resize', { cols: term.cols, rows: term.rows }); } catch { /* not laid out yet */ } };
    const stream = new EventSource('/api/terminal/stream' + query);
    stream.addEventListener('open', () => { term.reset(); tell.current.onStatus('Connected'); requestAnimationFrame(resize); });
    stream.addEventListener('output', (e) => term.write(JSON.parse((e as MessageEvent).data) as string));
    stream.addEventListener('ended', (e) => { const said = String(JSON.parse((e as MessageEvent).data)); closed = true; stream.close(); tell.current.onStatus(said); tell.current.onEnded?.(said); });
    stream.addEventListener('confirm', (e) => { closed = true; stream.close(); tell.current.onStatus('Waiting for you'); tell.current.onConfirm?.(String(JSON.parse((e as MessageEvent).data))); });
    stream.onerror = () => { if (!closed) tell.current.onStatus('Reconnecting…'); };
    const typed = term.onData((data) => { for (let i = 0; i < data.length; i += 4000) send('input', { data: data.slice(i, i + 4000) }); });
    const watcher = new ResizeObserver(() => requestAnimationFrame(resize));
    watcher.observe(box.current);
    return () => { closed = true; watcher.disconnect(); typed.dispose(); stream.close(); term.dispose(); fit.current = null; };
  }, [what, again]);

  useEffect(() => { if (active) requestAnimationFrame(() => { try { fit.current?.fit(); } catch { /* hidden */ } box.current?.querySelector('textarea')?.focus(); }); }, [active]);
  return <div className={className ?? 'min-h-0 flex-1'} ref={box} />;
}
