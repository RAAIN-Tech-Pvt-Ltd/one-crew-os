/**
 * The router delivers one message at a time and waits for the answer, so a target that talks to a network service does it
 * from a short child process and waits for that. Anything secret (a session, a webhook address, a password) goes to the
 * child on standard input, never on its command line, and never comes back in an error.
 */
import { spawnSync } from 'node:child_process';

/** Runs `script` (an ES module, as text) with `input` as JSON on standard input; its last JSON line on standard output is the answer. */
export function runChild<T>(script: string, input: unknown, timeoutMs = 60_000): T | { error: string } {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify(input), encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 });
  if (r.error) return { error: r.error.message };
  try { return JSON.parse(r.stdout) as T; } catch { return { error: r.status === null ? 'it took too long and was stopped' : 'no answer' }; }
}

const POST = `let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', async () => {
  const { url, headers, body } = JSON.parse(input);
  try {
    const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) });
    const text = (await r.text()).slice(0, 2000);
    process.stdout.write(JSON.stringify({ status: r.status, text }));
  } catch (e) { process.stdout.write(JSON.stringify({ status: 0, text: '', error: String((e && e.cause && e.cause.code) || (e && e.message) || e) })); }
});`;

/** One HTTPS POST, waited for. `status` 0 means it never got an answer; `error` then says why. */
export function postSync(url: string, headers: Record<string, string>, body: string): { status: number; text: string; error?: string } {
  const r = runChild<{ status: number; text: string; error?: string }>(POST, { url, headers, body }, 30_000);
  return 'status' in r ? r : { status: 0, text: '', error: r.error };
}

/** Takes a secret out of a message before it is shown or logged. */
export const redact = (text: string, ...secrets: (string | undefined)[]): string => secrets.reduce<string>((t, s) => (s ? t.split(s).join('[secret]') : t), text);
