import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerAsk, ask, askFile } from '../src/core/agentpane/permit.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { assessRequest } from '../src/core/agentpane/tier.ts';
import { decide, writePolicy } from '../src/core/schedule/autonomy.ts';
import { scheduleCommand } from '../src/core/schedule/cli.ts';
import { validate } from '../src/core/schedule/schedule.ts';

const HIGH = { command: 'git push --force origin main' };
const MEDIUM = { file_path: 'src/a.ts' };

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'auto-'));
  const root = join(home, 'repo');
  mkdirSync(root, { recursive: true });
  return { home, root, store: new PaneStore(root, home), done: () => rmSync(home, { recursive: true, force: true }) };
}

test('each level decides each risk tier: ask asks for every change, guarded asks only for high risk, autonomous refuses high risk unless the job auto-approves', () => {
  const table = (autonomy: 'ask' | 'guarded' | 'autonomous', autoApprove = false) => (['low', 'medium', 'high'] as const).map((t) => decide({ autonomy, autoApprove }, t));
  assert.deepEqual(table('ask'), ['allow', 'ask', 'ask']);
  assert.deepEqual(table('guarded'), ['allow', 'allow', 'ask']);
  assert.deepEqual(table('autonomous'), ['allow', 'allow', 'refuse']);
  assert.deepEqual(table('autonomous', true), ['allow', 'allow', 'allow']);
  assert.deepEqual(table('ask', true), ['allow', 'ask', 'allow'], 'auto-approve is the job opting in to its high-risk steps');
});

test('an unattended session answers from its policy: it allows, refuses and logs without a person, and waits only when the policy asks', async () => {
  const w = workspace();
  try {
    assert.equal(assessRequest(w.root, 'Bash', HIGH).tier, 'high');
    assert.equal(assessRequest(w.root, 'Edit', MEDIUM).tier, 'medium');
    writePolicy(w.store, 'job-a', { autonomy: 'autonomous', autoApprove: false, waitMinutes: 1 });
    assert.equal(await ask(w.store, 'job-a', 'Edit', MEDIUM, 50, 5), 'yes', 'an ordinary change goes through');
    assert.equal(await ask(w.store, 'job-a', 'Bash', HIGH, 50, 5), 'no', 'a high-risk step is refused with nobody to ask');
    assert.match(readFileLog(w.store, 'job-a'), /refused by policy autonomous/);

    writePolicy(w.store, 'job-b', { autonomy: 'autonomous', autoApprove: true, waitMinutes: 1 });
    assert.equal(await ask(w.store, 'job-b', 'Bash', HIGH, 50, 5), 'yes', 'the job opted in');
    assert.match(readFileLog(w.store, 'job-b'), /allowed by policy autonomous/);
  } finally { w.done(); }
});

test('a guarded session waits for a person on a high-risk step, takes their answer, and refuses when nobody answers', async () => {
  const w = workspace();
  try {
    writePolicy(w.store, 'job-c', { autonomy: 'guarded', autoApprove: false, waitMinutes: 1 });
    const pending = ask(w.store, 'job-c', 'Bash', HIGH, undefined, 5);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(readdirSync(w.store.dir).includes('job-c.ask'), 'the question is waiting');
    answerAsk(w.store, 'job-c', 'yes');
    assert.equal(await pending, 'yes');

    // No answer: the wait is the policy's minutes; a shorter wait is passed here only to keep the test quick.
    writePolicy(w.store, 'job-d', { autonomy: 'guarded', autoApprove: false, waitMinutes: 0.0005 });
    assert.equal(await ask(w.store, 'job-d', 'Bash', HIGH, undefined, 5), 'no');
  } finally { w.done(); }
});

test('a session a person sits in has no policy and keeps asking', async () => {
  const w = workspace();
  try {
    const pending = ask(w.store, 'pane-1', 'Edit', MEDIUM, 2000, 5);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(readdirSync(w.store.dir).includes('pane-1.ask'));
    answerAsk(w.store, 'pane-1', 'no');
    assert.equal(await pending, 'no');
  } finally { w.done(); }
});

test('schedule add takes the autonomy flags, refuses a bad level, and approvals lists and answers waiting steps', async () => {
  const w = workspace();
  try {
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home: w.home };
    assert.equal(await scheduleCommand(['add', 'j', '--agent', 'claude', '--from-check', 'audit', '--budget', '2', '--at', 'daily 02:00', '--autonomy', 'reckless'], w.root, io), 2);
    assert.match(out.join(' '), /autonomy is ask, guarded or autonomous/);
    assert.equal(await scheduleCommand(['add', 'j', '--agent', 'claude', '--from-check', 'audit', '--budget', '2', '--at', 'daily 02:00', '--autonomy', 'autonomous', '--auto-approve', '--approval-wait', '15'], w.root, io), 0);
    assert.equal(validate({ version: 1, jobs: [{ id: 'x', check: 'agent', agent: 'claude', fromCheck: 'audit', at: 'daily 02:00', budgetUsd: 1, approvalWaitMinutes: 0 }] }).ok, false);

    out.length = 0;
    assert.equal(await scheduleCommand(['approvals'], w.root, io), 0);
    assert.match(out.join('\n'), /No step is waiting/);
    mkdirSync(w.store.dir, { recursive: true });
    writeFileSync(askFile(w.store, 'job-j-1'), JSON.stringify({ tool: 'Bash', detail: 'git push --force', tier: 'high' }));
    out.length = 0;
    assert.equal(await scheduleCommand(['approvals'], w.root, io), 0);
    assert.match(out.join('\n'), /job-j-1 {2}high risk {2}Bash git push --force/);
    assert.equal(await scheduleCommand(['approve', 'job-j-1', 'no'], w.root, io), 0);
    out.length = 0;
    assert.equal(await scheduleCommand(['approve', 'job-zzz', 'yes'], w.root, io), 2);
    assert.match(out.join(' '), /nothing is waiting in job-zzz/);
  } finally { w.done(); }
});

import { readFileSync } from 'node:fs';
const readFileLog = (store: PaneStore, id: string): string => readFileSync(join(store.dir, `${id}.log`), 'utf8');
