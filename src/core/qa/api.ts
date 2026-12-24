/** An API under test: one request at a time to the project's own address, and its answer as the screen. */
import { writeFileSync } from 'node:fs';
import type { Driver } from './carry.ts';
import { said } from './mcp.ts';
import type { Ready } from './prepare.ts';
import { addressIn, scrub } from './web.ts';

const REQUEST = { name: 'request', description: 'Sends one HTTP request to the app and gives its answer. A test account\'s name in the body or a header is replaced by its value.', inputSchema: { type: 'object', additionalProperties: false, required: ['path'], properties: { method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }, path: { type: 'string', description: 'A path of the app, such as /api/orders' }, headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { type: 'string' } } } };

export function openApi(ready: Ready, dir: string): Driver {
  let last = { path: '', text: 'Nothing was asked yet.' };
  let calls: string[] = [];
  const filled = (t: string): string => Object.entries(ready.secrets).reduce((x, [n, v]) => x.split(n).join(v), t);
  const driver: Driver = {
    tools: [REQUEST],
    call: async (_name, a) => {
      const url = addressIn(ready, String(a.path)), method = String(a.method ?? 'GET');
      calls.push(`answer = await call(${[method, String(a.path), ...(a.headers || a.body !== undefined ? [a.headers ?? {}] : []), ...(a.body !== undefined ? [String(a.body)] : [])].map((x) => JSON.stringify(x)).join(', ')});`);
      const headers = Object.fromEntries(Object.entries((a.headers ?? {}) as Record<string, string>).map(([k, v]) => [k, filled(String(v))]));
      try {
        const r = await fetch(url, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(60_000), ...(a.body === undefined ? {} : { body: filled(String(a.body)) }) });
        const body = (await r.text()).slice(0, 50_000);
        last = { path: new URL(url).pathname, text: [`${method} ${String(a.path)}`, `${r.status} ${r.statusText}`.trim(), ...[...r.headers].filter(([k]) => /^(content-type|location|set-cookie)$/.test(k)).map(([k, v]) => `${k}: ${k === 'set-cookie' ? v.split('=')[0] : v}`), '', body].join('\n') };
        return said(last.text);
      } catch (e) { last = { path: new URL(url).pathname, text: `${method} ${String(a.path)}\nno answer: ${(e as Error).message}` }; return said(last.text, true); }
    },
    code: () => calls.splice(0),
    play: async (statement) => {
      const call = /^answer = await call\((.*)\);$/s.exec(statement)?.[1], words = /^expect\(await said\(answer\)\)(\.not)?\.toContain\((".*")\);$/.exec(statement);
      if (call !== undefined) { const [method, path, headers, body] = JSON.parse(`[${call}]`) as [string, string, Record<string, string>?, string?]; const r = await driver.call('request', { method, path, ...(headers ? { headers } : {}), ...(body === undefined ? {} : { body }) }); calls = []; if (r.isError) throw new Error(last.text.split('\n')[1]); return; }
      if (!words) throw new Error('it holds a statement onecrew cannot repeat');
      if (last.text.includes(JSON.parse(words[2]!) as string) === (words[1] === '.not')) throw new Error(`the answer ${words[1] ? 'holds' : 'does not hold'} ${words[2]}`);
    },
    proof: (words, gone) => `expect(await said(answer))${gone ? '.not' : ''}.toContain(${JSON.stringify(words)});`,
    capture: async (base) => { writeFileSync(`${base}.txt`, last.text); return last.text; },
    check: async (c) => {
      if (c.kind === 'url') return { met: last.path.endsWith(c.value), saw: `the last address was ${last.path}` };
      if (c.kind === 'title') return { met: false, saw: 'an API has no title' };
      const has = last.text.includes(c.value);
      return { met: c.kind === 'text' ? has : !has, saw: has ? 'the last answer holds it' : 'the last answer does not hold it' };
    },
    close: async () => { scrub(dir, ready.secrets); return []; },
  };
  return driver;
}
