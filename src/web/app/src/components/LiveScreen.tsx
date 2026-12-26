// The screen of a case that is running. An Android phone sends its own video, which the browser decodes; until that shows,
// and wherever it cannot, the pictures of the screen do.
import { useEffect, useRef, useState } from 'react';
import { codecOf, reader } from '../lib/frames.ts';

// A phone's screen is tall: the whole of it stays in the window.
const LOOK = 'block max-h-[80vh] min-h-48 w-full bg-muted/40 object-contain';

/** Plays the recording at `url` on the canvas until it ends, and says when its first picture is there. */
async function play(url: string, canvas: HTMLCanvasElement, signal: AbortSignal, shown: () => void): Promise<void> {
  const r = await fetch(url, { signal }), body = r.ok ? r.body?.getReader() : undefined;
  if (!body) return;
  let wrong: Error | undefined;
  const pen = canvas.getContext('2d')!, decoder = new VideoDecoder({
    output: (f) => { if (canvas.width !== f.displayWidth || canvas.height !== f.displayHeight) { canvas.width = f.displayWidth; canvas.height = f.displayHeight; } pen.drawImage(f, 0, 0); f.close(); shown(); },
    error: (e) => { wrong = e; },
  });
  try {
    const frames = reader();
    let codec: string | undefined;
    for (let p = await body.read(); !p.done && !wrong; p = await body.read()) {
      for (const f of frames(p.value)) {
        const own = f.key ? codecOf(f.data) : undefined;
        if (own && own !== codec) { codec = own; decoder.configure({ codec, optimizeForLatency: true }); }
        if (codec) decoder.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: Math.round(f.at * 1000), data: f.data }));
      }
    }
    if (wrong) throw wrong;
    if (codec) await decoder.flush();
  } finally { void body.cancel().catch(() => undefined); if (decoder.state !== 'closed') decoder.close(); }
}

export function LiveScreen({ run, id, name, video }: { run: string; id: string; name: string; video: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), [plays, setPlays] = useState(false);
  const which = `run=${encodeURIComponent(run)}&case=${encodeURIComponent(id)}`;
  useEffect(() => {
    if (!video || !('VideoDecoder' in window)) return;
    const stop = new AbortController();
    const now = (on: boolean) => { if (!stop.signal.aborted) setPlays(on); };
    play(`/api/qa-video?${which}`, canvas.current!, stop.signal, () => now(true)).catch(() => undefined).finally(() => now(false));
    return () => { stop.abort(); setPlays(false); };
  }, [which, video]);
  return (
    <>
      {plays ? null : <img src={`/api/qa-live?${which}`} alt={name} className={LOOK} />}
      {video ? <canvas ref={canvas} role="img" aria-label={name} hidden={!plays} className={plays ? LOOK : undefined} /> : null}
    </>
  );
}
