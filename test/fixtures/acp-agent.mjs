// A stand-in ACP agent for the tests. The mode (first argument) chooses how it behaves, including badly.
import { createInterface } from 'node:readline';

const mode = process.argv[2] ?? 'ok';
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
let pendingPrompt;

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    if (mode === 'silent') return;
    return reply(m.id, { protocolVersion: mode === 'old' ? 7 : 1, agentCapabilities: {}, agentInfo: { name: 'standin', version: '1.0' }, authMethods: [] });
  }
  if (m.method === 'session/new') {
    if (mode === 'auth') return send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'auth_required' } });
    if (mode === 'nokey') return send({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Gemini API key is missing or not configured.' } });
    return reply(m.id, { sessionId: 's1' });
  }
  if (m.method === 'session/cancel') {
    if (mode === 'deaf') return;
    return reply(pendingPrompt, { stopReason: 'cancelled' });
  }
  if (m.method === 'session/prompt') {
    pendingPrompt = m.id;
    if (mode === 'crash') { update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'starting\n' } }); return process.exit(9); }
    if (mode === 'flood') { for (let i = 0; i < 80; i++) process.stdout.write('not a message\n'); return; }
    if (mode === 'huge') { process.stdout.write(`${'x'.repeat(9000)}\n`); return reply(m.id, { stopReason: 'end_turn' }); }
    if (mode === 'hang' || mode === 'deaf') return;
    if (mode === 'secret') {
      update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `key ${'AKIA'}ABCDEFGHIJKLMNOP\nplain line\n` } });
      return reply(m.id, { stopReason: 'end_turn' });
    }
    if (mode === 'permission') {
      return send({ jsonrpc: '2.0', id: 'p1', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't1', title: 'Delete the database' }, options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } });
    }
    if (mode === 'fs') return send({ jsonrpc: '2.0', id: 'f1', method: 'fs/read_text_file', params: { sessionId: 's1', path: '/etc/passwd' } });
    update('s1', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit app.ts', status: 'pending' });
    update('s1', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `done: ${m.params.prompt[0].text}\n` } });
    return reply(m.id, { stopReason: 'end_turn' });
  }
  // The client's answer to something this agent asked.
  if (m.id === 'p1') {
    update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `outcome ${JSON.stringify(m.result.outcome)}\n` } });
    return reply(pendingPrompt, { stopReason: 'end_turn' });
  }
  if (m.id === 'f1') {
    update('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `refused ${m.error?.code}\n` } });
    return reply(pendingPrompt, { stopReason: 'end_turn' });
  }
});
