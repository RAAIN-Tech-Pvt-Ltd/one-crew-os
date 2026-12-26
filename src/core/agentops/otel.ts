/**
 * Receives OpenTelemetry log events from Claude Code over OTLP/HTTP JSON and turns each `claude_code.api_request`
 * event into a usage record. Claude Code must export JSON (`OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, logs exporter
 * `otlp`) to this loopback address. Attribute names follow the provider's monitoring page and are read tolerantly; an
 * event without them is skipped, never guessed.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { UsageRecord } from '../ledger/record.ts';

type Attr = { key?: string; value?: { stringValue?: string; intValue?: string | number; doubleValue?: number } };

function attrs(list: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!Array.isArray(list)) return out;
  for (const a of list as Attr[]) {
    if (!a?.key || !a.value) continue;
    const v = a.value;
    if (v.stringValue !== undefined) out[a.key] = v.stringValue;
    else if (v.intValue !== undefined) out[a.key] = Number(v.intValue);
    else if (v.doubleValue !== undefined) out[a.key] = v.doubleValue;
  }
  return out;
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : typeof v === 'string' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);

/** Usage records from one OTLP logs payload. */
export function recordsFromOtlpLogs(payload: unknown, context: { account?: string; project?: string; user?: string } = {}, now = Date.now()): UsageRecord[] {
  const out: UsageRecord[] = [];
  const p = payload as { resourceLogs?: { resource?: { attributes?: unknown }; scopeLogs?: { logRecords?: { timeUnixNano?: string; body?: { stringValue?: string }; attributes?: unknown }[] }[] }[] };
  for (const rl of p?.resourceLogs ?? []) {
    const resource = attrs(rl.resource?.attributes);
    for (const sl of rl.scopeLogs ?? []) {
      for (const rec of sl.logRecords ?? []) {
        const a = { ...resource, ...attrs(rec.attributes) };
        const name = String(a['event.name'] ?? rec.body?.stringValue ?? '');
        if (!name.endsWith('api_request') || typeof a.model !== 'string') continue;
        const nano = Number(rec.timeUnixNano);
        const ts = Number.isFinite(nano) && nano > 0 ? Math.round(nano / 1e6) : now;
        const session = typeof a['session.id'] === 'string' ? a['session.id'] : undefined;
        const request = typeof a.request_id === 'string' ? a.request_id : `${ts}:${out.length}`;
        const cost = typeof a.cost_usd === 'number' ? a.cost_usd : typeof a.cost_usd === 'string' ? Number(a.cost_usd) : undefined;
        out.push({
          id: `otel:${session ?? ''}:${request}`, ts, provider: 'claude', model: a.model, session, ...context,
          inputTokens: n(a.input_tokens), outputTokens: n(a.output_tokens), cacheReadTokens: n(a.cache_read_tokens), cacheWriteTokens: n(a.cache_creation_tokens),
          ...(cost !== undefined && Number.isFinite(cost) ? { costUsd: cost } : {}),
          costKind: cost !== undefined && Number.isFinite(cost) ? 'estimated' : 'unknown',
          source: 'otel',
        });
      }
    }
  }
  return out;
}

/** A loopback-only receiver. `sink` stores the records; the server answers every request quickly and bounds bodies. */
export function startOtelReceiver(port: number, sink: (records: UsageRecord[]) => Promise<unknown>, context: { account?: string; project?: string; user?: string } = {}): Promise<Server> {
  const server = createServer((req, res) => {
    // A page in a browser always names its origin; an agent never does.
    if (req.headers.origin !== undefined) { res.writeHead(403).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size > 4 * 1024 * 1024) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      if (req.url !== '/v1/logs') { res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); return; }
      try {
        const records = recordsFromOtlpLogs(JSON.parse(Buffer.concat(chunks).toString('utf8')), context);
        void sink(records).then(() => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'), () => res.writeHead(500).end());
      } catch {
        res.writeHead(400).end();
      }
    });
  });
  return new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => ok(server)); });
}
