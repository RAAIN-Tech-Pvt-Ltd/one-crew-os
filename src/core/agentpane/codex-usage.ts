/**
 * Codex has no usage subcommand: its `/status` screen reads the limits from its app server, and so does this. Messages
 * are one JSON object a line, and no model is asked.
 */
interface Window { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null }
interface Reply { id?: number; result?: { rateLimits?: { planType?: string | null; primary?: Window | null; secondary?: Window | null } }; error?: { message?: string } }

export const CODEX_USAGE = ['app-server'];

function windowLine(w: Window): string {
  const mins = w.windowDurationMins ?? 0;
  const name = mins >= 10_080 ? 'Weekly limit' : mins >= 60 ? `${Math.round(mins / 60)}h limit` : 'Limit';
  return `${name}: ${w.usedPercent}% used${w.resetsAt ? ` · resets ${new Date(w.resetsAt * 1000).toLocaleString()}` : ''}`;
}

/** Feed it the server's lines. It writes the requests, says the answer, and gives the exit code once there is one. */
export function codexUsage(write: (message: object) => void, said: (lines: string[]) => void): (line: string) => number | undefined {
  write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'onecrew', version: '1' } } });
  return (line) => {
    let reply: Reply;
    try { reply = JSON.parse(line) as Reply; } catch { said([line]); return undefined; }
    if (reply.error) { said([reply.error.message ?? 'codex could not report its limits']); return 1; }
    if (reply.id === 1) {
      write({ method: 'initialized' });
      write({ id: 2, method: 'account/rateLimits/read' });
    }
    if (reply.id !== 2) return undefined;
    const limits = reply.result?.rateLimits;
    const windows = [limits?.primary, limits?.secondary].flatMap((w) => (w ? [windowLine(w)] : []));
    said([...(limits?.planType ? [`Plan: ${limits.planType}`] : []), ...(windows.length ? windows : ['codex reported no limits for this account'])]);
    return 0;
  };
}
