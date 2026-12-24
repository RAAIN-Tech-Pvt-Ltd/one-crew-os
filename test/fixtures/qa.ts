/** A workspace with an app and cases, and a stand-in for the agent that speaks to the run's own tools as a real one does. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/core/browser.ts';
import type { Agent } from '../../src/core/qa/agent.ts';
import { readCases, type Case } from '../../src/core/qa/cases.ts';
import type { ToolResult } from '../../src/core/qa/mcp.ts';
import { textOf } from '../../src/core/qa/mcp.ts';
import type { RunDeps } from '../../src/core/qa/run.ts';
import { qaSettings } from '../../src/core/qa/settings.ts';
import { webTool } from '../../src/core/qa/tools.ts';

/** Why a test with a real browser cannot run here, or false. */
export const noWeb: string | false = !findBrowser() ? 'no Chrome, Chromium or Edge here' : !webTool('@playwright/mcp', process.cwd()) ? 'Playwright MCP is not installed here (onecrew qa setup)' : false;

export type Hands = { call: (name: string, args?: Record<string, unknown>) => Promise<string>; tools: () => Promise<string[]>; /** The reference the page's list of elements gives one. */ ref: (what: RegExp) => Promise<string> };
/** An agent that does what `work` says, and counts how often it was asked. */
export function standIn(work: (h: Hands, prompt: string) => Promise<void>): Agent & { asked: number } {
  const agent = (async (o) => {
    agent.asked++;
    let id = 0;
    const ask = async (method: string, params: object): Promise<Record<string, unknown>> => {
      const r = await fetch(o.server, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
      return ((await r.json()) as { result: Record<string, unknown> }).result;
    };
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } });
    const call = async (name: string, args = {}): Promise<string> => textOf((await ask('tools/call', { name, arguments: args })) as unknown as ToolResult);
    await work({ call, tools: async () => ((await ask('tools/list', {})).tools as { name: string }[]).map((t) => t.name), ref: async (what) => {
      const line = (await call('browser_snapshot')).split('\n').find((l) => what.test(l));
      const m = /\[ref=(\w+)\]/.exec(line ?? '');
      if (!m) throw new Error(`nothing on the page is ${String(what)}`);
      return m[1]!;
    } }, o.prompt);
    return { account: 'stand-in', model: 'none' };
  }) as Agent & { asked: number };
  agent.asked = 0;
  return agent;
}

export function qaWorkspace(project: object, cases: Record<string, string>, more: { concurrency?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qa-run-')), home = mkdtempSync(join(tmpdir(), 'qa-run-home-')), said: string[] = [];
  mkdirSync(join(root, '.onecrew'));
  mkdirSync(join(root, 'qa', 'cases'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'qa.json'), JSON.stringify({ version: 1, ...more, projects: { web: project } }));
  for (const [id, text] of Object.entries(cases)) writeFileSync(join(root, 'qa', 'cases', `${id}.yaml`), text);
  const all = readCases(root);
  if (all.wrong.length) throw new Error(JSON.stringify(all.wrong));
  const deps = (agent: Agent, o: Partial<RunDeps> = {}): RunDeps => ({ root, home, settings: qaSettings(root), folder: () => undefined, env: { ...process.env, QA_EMAIL: 'tester@acme.dev', QA_PASSWORD: 'hunter2-of-the-test', ONECREW_QA_TOOLS: process.env.ONECREW_QA_TOOLS ?? process.cwd() }, log: (t) => said.push(t), everyMs: 20, agent, ...o });
  return { root, home, said, cases: all.cases as Case[], deps };
}

export const SIGN_IN = (extra = ''): string => `name: Signing in and using a coupon lowers the total
target: web
start: /login
steps:
  - Sign in with the test user
  - Apply the coupon SAVE5
expect:
  - The total goes from $20 to $15
checks:
  - text: Total: $15
  - url: /cart
tags: [smoke]
${extra}`;
/** What a good tester does with that case. */
export const signIn = async (h: Hands): Promise<void> => {
  await h.call('case');
  await h.call('browser_fill_form', { fields: [{ name: 'Email', type: 'textbox', target: await h.ref(/textbox "Email"/), value: 'USER_EMAIL' }, { name: 'Password', type: 'textbox', target: await h.ref(/textbox "Password"/), value: 'USER_PASSWORD' }] });
  await h.call('browser_click', { element: 'Sign in button', target: await h.ref(/button /) });
  await h.call('step_done', { step: 1, worked: /heading "Cart"/.test(await h.call('browser_snapshot')), saw: 'The cart is open' });
  await h.call('browser_type', { element: 'Coupon', target: await h.ref(/textbox "Coupon"/), text: 'SAVE5' });
  await h.call('browser_click', { element: 'Apply', target: await h.ref(/button "Apply"/) });
  const total = /\$\d+/.exec(await h.call('browser_snapshot'))![0];
  await h.call('step_done', { step: 2, worked: true, saw: `The total is ${total}` });
  await h.call('judge', { expectation: 1, met: total === '$15', saw: `The total is ${total}`, shown: `Total: ${total}` });
};
export const ACCOUNTS = { user: { email: 'QA_EMAIL', password: 'QA_PASSWORD' } };
