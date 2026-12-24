/**
 * One recorded run as an OpenTelemetry trace (OTLP/HTTP JSON), so any backend that reads OpenTelemetry can show it.
 * Export is a command the person runs; nothing is sent unless they name an endpoint.
 *
 * The run is the root span and each phase of its timeline a child. A tool call is an event on its phase, not a span:
 * the provider adapters record when a tool started but not when it ended, and a span with an invented end would lie.
 * The `gen_ai.*` names follow the OpenTelemetry GenAI conventions, which are still at Development status, so a
 * backend may rename them; the `onecrew.*` names are ours.
 */
import { createHash } from 'node:crypto';
import type { RunEvent, RunRecord } from './store.ts';
import { isFinal } from './store.ts';
import { timeline } from './timeline.ts';

type Value = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
interface Attribute { key: string; value: Value }

const hex = (seed: string, bytes: number): string => createHash('sha256').update(seed).digest('hex').slice(0, bytes * 2);
const nano = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();

function attr(key: string, v: string | number | boolean | undefined): Attribute[] {
  if (v === undefined || v === '') return [];
  if (typeof v === 'string') return [{ key, value: { stringValue: v } }];
  if (typeof v === 'boolean') return [{ key, value: { boolValue: v } }];
  return [{ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } }];
}

/** Status codes of the OTLP protocol: 1 is OK, 2 is an error, 0 is unset (the run has not ended well or badly). */
const statusOf = (state: RunRecord['state']): { code: number; message?: string } =>
  state === 'COMPLETED' ? { code: 1 } : state === 'FAILED' ? { code: 2, message: 'the run failed' } : state === 'CANCELLED' ? { code: 2, message: 'the run was cancelled' } : { code: 0 };

export interface OtlpTraces { resourceSpans: { resource: { attributes: Attribute[] }; scopeSpans: { scope: { name: string }; spans: unknown[] }[] }[] }

export function runToOtlp(run: RunRecord, events: readonly RunEvent[], version: string, now = Date.now()): OtlpTraces {
  const traceId = hex(`trace:${run.id}`, 16);
  const rootId = hex(`span:${run.id}`, 8);
  const rootEnd = run.endedAt ?? (isFinal(run.state) ? run.updatedAt : now);
  const phases = timeline(run, events);
  const spans: unknown[] = [{
    traceId, spanId: rootId, name: 'onecrew.run', kind: 1,
    startTimeUnixNano: nano(run.startedAt), endTimeUnixNano: nano(rootEnd),
    attributes: [
      ...attr('onecrew.run.id', run.id), ...attr('onecrew.run.state', run.state), ...attr('onecrew.run.item', run.item),
      ...attr('gen_ai.provider.name', run.provider), ...attr('gen_ai.request.model', run.model),
      ...attr('gen_ai.usage.input_tokens', run.tokens.input), ...attr('gen_ai.usage.output_tokens', run.tokens.output),
      ...attr('onecrew.cost.usd', run.costUsd), ...attr('onecrew.tool_calls', run.toolCalls),
      ...attr('onecrew.files.modified', run.modified.length), ...attr('onecrew.tests.failed', run.tests.filter((t) => !t.ok).length),
    ],
    status: statusOf(run.state),
  }];
  phases.forEach((p, i) => {
    const end = p.to ?? (p.running ? now : p.from);
    spans.push({
      traceId, spanId: hex(`phase:${run.id}:${i}`, 8), parentSpanId: rootId, name: `onecrew.phase ${p.group}`, kind: 1,
      startTimeUnixNano: nano(p.from), endTimeUnixNano: nano(Math.max(end, p.from)),
      attributes: [...attr('onecrew.phase', p.group), ...attr('onecrew.run.state', p.state), ...attr('onecrew.phase.running', p.running)],
      events: [
        ...p.tools.map((t) => ({ timeUnixNano: nano(t.at), name: 'tool', attributes: [...attr('onecrew.tool.name', t.name), ...attr('onecrew.tool.detail', t.detail), ...attr('onecrew.tool.number', t.n)] })),
        ...p.notes.map((note) => ({ timeUnixNano: nano(p.from), name: 'note', attributes: attr('onecrew.note', note) })),
      ],
      status: { code: 0 },
    });
  });
  return {
    resourceSpans: [{
      resource: { attributes: [...attr('service.name', 'onecrew'), ...attr('service.version', version)] },
      scopeSpans: [{ scope: { name: 'onecrew.runs' }, spans }],
    }],
  };
}

/** Sends the traces to an OTLP/HTTP endpoint (`<endpoint>/v1/traces`). A refusal is an error, never ignored. */
export async function sendOtlp(endpoint: string, traces: OtlpTraces, fetcher: typeof fetch = fetch): Promise<void> {
  const url = new URL(endpoint.replace(/\/+$/, '') + (/\/v1\/traces$/.test(endpoint) ? '' : '/v1/traces'));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`the endpoint must be http or https, not ${url.protocol}`);
  const res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(traces), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url.origin} answered ${res.status} ${res.statusText}`);
}
