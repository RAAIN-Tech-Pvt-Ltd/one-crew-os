/** `onecrew workflow`: pick the right way to do a piece of work and be walked, or driven, through it. */
import { existsSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, relative } from 'node:path';
import { READ_ONLY_ARGS } from '../agentops/review.ts';
import { noAccountYet } from '../agentpane/connect.ts';
import { readSettings, type Pack } from '../roles/pack.ts';
import { packsAt, storeAt } from '../roles/service.ts';
import { runTask, shellGate } from '../agentops/runner.ts';
import type { Deps, TaskInput } from '../agentops/runner.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import type { Provider } from '../capacity/accounts.ts';
import { LedgerStore } from '../ledger/store.ts';
import { dataHome } from '../paths.ts';
import { loadOptions } from '../standards/options.ts';
import { writeJsonAtomic } from '../state.ts';
import { kindOfPhase } from '../routing/kinds.ts';
import { current, findRun, finishStep, isOpen, redo, runs, saveRun, startRun, stepPrompt, suggest, workflows, WorkflowError } from './engine.ts';
import type { Found, Run } from './engine.ts';
import type { WorkflowStep } from './templates.ts';

export const WORKFLOW_USAGE = `onecrew workflow                          the workflows, by kind of work
onecrew workflow suggest "<goal>"         which one fits
onecrew workflow show <id>                its steps and where you decide
onecrew workflow start <id> "<goal>"      begin; the run is saved in the repository
onecrew workflow next [run]               the step you are on, ready to hand to an agent
onecrew workflow done [run] ["<note>"]    finish it (a command step runs its command instead)
onecrew workflow approve [run] ["<note>"] a person's yes at a gate     back <step> [run] ["<why>"]   redo from a step
onecrew workflow run [run] [--edit]       let your agent do the steps until a person is needed; --edit lets it change files
onecrew workflow skip [run] "<why>"       stop [run]       status
onecrew workflow customize <id>           copy one into .onecrew/workflows/ to make it yours`;

/** The role assistant that takes a step: the one the step names, when it is on. Off, the step is any agent's or yours. */
function roleOf(root: string, step: WorkflowStep, env: NodeJS.ProcessEnv): Pack | undefined {
  if (!step.role || !readSettings(root).enabled.includes(step.role)) return undefined;
  const pack = packsAt({ root, home: dataHome(env) }).packs.find((p) => p.name === step.role);
  if (!pack) throw new WorkflowError(`"${step.title}" belongs to the role '${step.role}', which no pack provides`);
  // A role that may only read never gets a step that changes files, whatever the workflow says.
  if (step.edits && pack.edits !== 'workflow') throw new WorkflowError(`refused: "${step.title}" changes files, and the ${pack.title} may only read. Give the step to a role whose pack says edits: workflow, or take it yourself`);
  return pack;
}

/** The modes in which an agent may change files without asking, as each one's help names them. */
const EDIT_ARGS: Partial<Record<Provider, string[]>> = {
  claude: ['--permission-mode', 'acceptEdits'],
  codex: ['--sandbox', 'workspace-write'],
  gemini: ['--approval-mode', 'auto_edit'],
};

export interface WorkflowIO {
  out: (t: string) => void;
  env?: NodeJS.ProcessEnv;
  /** Replaced in tests: how agent steps and command steps are run. */
  deps?: Partial<Deps>;
  has?: (command: string) => Promise<boolean>;
}

/** Reading and deciding gets the planning model, changing files the building one, unless the step says otherwise. */
export function stepPhase(step: WorkflowStep): NonNullable<WorkflowStep['phase']> {
  if (step.phase) return step.phase;
  if (step.id === 'review') return 'review';
  if (step.edits) return step.id === 'record' ? 'docs' : 'implement';
  return /record|follow|draft|materials/.test(step.id) ? 'docs' : 'plan';
}

const MARK = { done: 'x', skipped: '-', waiting: ' ' } as const;

function showStep(io: WorkflowIO, run: Run): void {
  const i = current(run);
  if (run.stopped) { io.out(`${run.id} is stopped: ${run.stopped}`); return; }
  if (i < 0) { io.out(`${run.id} is finished: ${run.goal}`); return; }
  const step = run.steps[i]!;
  const how = step.kind === 'approve' ? `Your decision: onecrew workflow approve ${run.id}   or send it back: onecrew workflow back <step> ${run.id}`
    : step.kind === 'command' ? `Runs: ${step.command}   with: onecrew workflow done ${run.id}`
    : step.kind === 'person' ? `Yours to do, then: onecrew workflow done ${run.id} "<what happened>"`
    : `Hand it to your agent (or: onecrew workflow run ${run.id}${step.edits ? ' --edit' : ''}), then: onecrew workflow done ${run.id} "<result>"`;
  io.out(`${run.id}  step ${i + 1}/${run.steps.length}: ${step.title}  [${step.kind}${step.edits ? ', changes files' : ''}]`);
  io.out(`  ${step.do}`);
  io.out(`  ${how}`);
}

/** An approval typed by an agent is not an approval. This catches the ordinary case; it is not a security boundary. */
function agentSession(env: NodeJS.ProcessEnv): string | null {
  return env.CLAUDECODE ? 'a Claude Code session' : env.ONECREW_AGENT ? `an agent session (${env.ONECREW_AGENT})` : null;
}

async function runCommandStep(root: string, io: WorkflowIO, run: Run): Promise<boolean> {
  const step = run.steps[current(run)]!;
  io.out(`running: ${step.command}`);
  const result = await (io.deps?.gate ?? shellGate)(step.command!, root);
  if (result.code !== 0) {
    io.out(result.output.split('\n').slice(-12).join('\n'));
    io.out(`Failed (exit ${result.code}). The step stays open: fix the cause, then run it again.`);
    return false;
  }
  finishStep(root, run, 'done', 'command', `\`${step.command}\` exited 0`);
  io.out('passed');
  return true;
}

async function drive(root: string, from: string, io: WorkflowIO, run: Run, mayEdit: boolean): Promise<number> {
  const env = io.env ?? process.env;
  const store = io.deps?.store ?? new AgentOpsStore(join(dataHome(env), 'agentops'));
  const deps: Deps = { store, ledger: new LedgerStore(store.ledgerRoot(), hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine'), ...io.deps };
  for (let i = current(run); i >= 0 && !run.stopped; i = current(run)) {
    const step = run.steps[i]!;
    if (step.kind === 'approve' || step.kind === 'person') { io.out('\nStopped: a person is needed here.'); showStep(io, run); return 0; }
    if (step.kind === 'command') {
      if (!(await runCommandStep(root, io, run))) return 1;
      continue;
    }
    if (step.edits && !mayEdit) {
      io.out(`\nStopped: "${step.title}" changes files. Let the agent do it with: onecrew workflow run ${run.id} --edit`);
      return 0;
    }
    if (!store.accounts().length) { io.out(await noAccountYet({ store, env: env as NodeJS.ProcessEnv, ...(io.has ? { has: io.has } : {}) })); return 1; }
    const role = roleOf(root, step, env as NodeJS.ProcessEnv);
    io.out(`\nstep ${i + 1}/${run.steps.length}: ${step.title}${role ? ` (${role.title})` : ''}`);
    const phase = stepPhase(step);
    const input: TaskInput = {
      phase, signals: { kind: kindOfPhase(phase) },
      prompt: stepPrompt(run, i, role), cwd: from, itemId: run.id, title: step.title,
      // A step that only reads is started in the agent's read-only mode, whatever its own settings allow.
      argsFor: (provider) => (provider === 'other' || provider === 'opencode' ? [] : step.edits ? (EDIT_ARGS[provider] ?? []) : READ_ONLY_ARGS[provider]),
      // OpenCode has no read-only mode here, so a reading step it takes runs in a copy of the project.
      ...(step.edits ? {} : { readOnly: true }),
    };
    const outcome = await runTask(deps, input);
    const answer = outcome.status === 'done' ? outcome.text.trim() : '';
    // The role's own record, beside its scheduled runs, with the cost when the agent says it.
    if (role && (outcome.status === 'done' || outcome.status === 'failed')) storeAt({ root, home: dataHome(env) }).log({ at: Date.now(), role: role.name, trigger: `workflow:${run.id}/${step.id}`, outcome: answer ? 'ok' : 'failed', ...(outcome.status === 'failed' ? { reason: outcome.reason.slice(0, 200) } : {}), findings: 0, spent: outcome.status === 'done' ? outcome.costUsd ?? 0 : 0 });
    if (outcome.status !== 'done') {
      io.out(outcome.status === 'queued' ? `Every account is at its limit; this step was not run. Run the workflow again after ${new Date(outcome.until).toTimeString().slice(0, 5)}.` : `Not done: ${outcome.reason}`);
      return 1;
    }
    if (!answer) { io.out('The agent answered with nothing; the step stays open.'); return 1; }
    io.out(answer);
    finishStep(root, run, 'done', `${role ? role.title : 'agent'} (${outcome.account})`, answer);
  }
  showStep(io, run);
  return 0;
}

export async function workflowCommand(args: string[], root: string, from: string, io: WorkflowIO, json = false): Promise<number> {
  const env = io.env ?? process.env;
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const [sub = 'list', ...rest] = args.filter((a) => !a.startsWith('--'));
  const unknown = [...flags].filter((f) => f !== '--edit' && f !== '--help');
  if (flags.has('--help') || sub === 'help') { io.out(WORKFLOW_USAGE); return 0; }
  if (unknown.length) { io.out(`unknown option ${unknown[0]}\n${WORKFLOW_USAGE}`); return 2; }
  const byId = (id: string | undefined): Found => {
    const found = workflows(root, from).find((w) => w.id === id);
    if (!found) throw new WorkflowError(`no workflow '${id ?? ''}'. List them: onecrew workflow`);
    return found;
  };
  /** `[run] words...`: a first word that is a run's id names it. */
  const target = (words: string[]): { run: Run; text: string } => {
    const named = words[0] !== undefined && runs(root).some((r) => r.id === words[0]);
    return { run: findRun(root, named ? words[0] : undefined), text: words.slice(named ? 1 : 0).join(' ') };
  };
  try {
    switch (sub) {
      case 'list': {
        const all = workflows(root, from);
        if (json) { io.out(JSON.stringify(all.map((w) => ({ id: w.id, title: w.title, area: w.area, when: w.when, source: w.source })), null, 2)); return 0; }
        for (const area of [...new Set(all.map((w) => w.area))]) {
          io.out(area);
          for (const w of all.filter((x) => x.area === area)) io.out(`  ${w.id.padEnd(15)} ${w.title}${w.when ? `: ${w.when}` : ''}${w.source === 'built-in' ? '' : '  (yours)'}`);
        }
        io.out('\nNot sure? onecrew workflow suggest "<what you want to do>"');
        return 0;
      }
      case 'suggest': {
        const fits = suggest(rest.join(' '), workflows(root, from));
        if (!fits.length) { io.out('Nothing matches those words. See them all: onecrew workflow'); return 1; }
        for (const w of fits) io.out(`${w.id.padEnd(15)} ${w.title}: ${w.when}`);
        io.out(`\nStart: onecrew workflow start ${fits[0]!.id} "${rest.join(' ').replace(/"/g, '')}"`);
        return 0;
      }
      case 'show': {
        const w = byId(rest[0]);
        if (json) { io.out(JSON.stringify(w, null, 2)); return 0; }
        io.out(`${w.title} (${w.id}, ${w.source === 'built-in' ? 'built-in' : relative(root, w.source)})`);
        w.steps.forEach((s, i) => io.out(`  ${String(i + 1).padStart(2)}. ${s.kind === 'approve' ? 'YOU DECIDE: ' : ''}${s.title}  [${s.role && s.kind === 'agent' ? `${s.role}, when that role is on` : s.kind}${s.edits ? ', changes files' : ''}]\n      ${s.do}${s.command ? `  (${s.command})` : ''}`));
        return 0;
      }
      case 'customize': {
        const w = byId(rest[0]);
        if (!loadOptions(root)) throw new WorkflowError('install the standards kit first: onecrew standards install');
        const file = join(root, '.onecrew', 'workflows', `${w.id}.json`);
        if (existsSync(file)) throw new WorkflowError(`${relative(root, file)} already exists; edit it`);
        mkdirSync(join(root, '.onecrew', 'workflows'), { recursive: true });
        const { source: _source, ...own } = w;
        writeJsonAtomic(file, own);
        io.out(`Wrote ${relative(root, file)}. Edit it and commit it; it now replaces the built-in here. For one project only, move it to that project's .onecrew/workflows/.`);
        return 0;
      }
      case 'start': {
        const run = startRun(root, byId(rest[0]), rest.slice(1).join(' '));
        showStep(io, run);
        return 0;
      }
      case 'status': {
        const all = runs(root);
        if (json) { io.out(JSON.stringify(all, null, 2)); return 0; }
        if (!all.length) { io.out('No runs yet. Start one: onecrew workflow start <id> "<goal>"'); return 0; }
        for (const r of all.slice(-15)) io.out(`${r.id.padEnd(28)} ${r.stopped ? 'stopped ' : isOpen(r) ? `step ${current(r) + 1}/${r.steps.length}` : 'finished'}  ${r.goal.slice(0, 60)}`);
        return 0;
      }
      case 'next': {
        const { run } = target(rest);
        if (json) { io.out(JSON.stringify({ run, step: run.steps[current(run)] ?? null, prompt: isOpen(run) ? stepPrompt(run, current(run)) : null }, null, 2)); return 0; }
        showStep(io, run);
        if (isOpen(run) && run.steps[current(run)]!.kind === 'agent') io.out(`\n--- prompt for the agent ---\n${stepPrompt(run, current(run))}`);
        io.out(`\n${run.steps.map((s, i) => `[${MARK[run.records[i]!.status]}] ${s.id}`).join('  ')}`);
        return 0;
      }
      case 'done': {
        const { run, text } = target(rest);
        const step = run.steps[current(run)];
        if (step?.kind === 'approve') throw new WorkflowError(`this is a gate: onecrew workflow approve ${run.id}`);
        if (step?.kind === 'command' && isOpen(run)) { if (!(await runCommandStep(root, io, run))) return 1; }
        else {
          if (step && !text) throw new WorkflowError('say what happened: onecrew workflow done "<result>"');
          finishStep(root, run, 'done', agentSession(env) ? 'agent' : 'person', text);
        }
        showStep(io, run);
        return 0;
      }
      case 'approve': {
        const { run, text } = target(rest);
        if (run.steps[current(run)]?.kind !== 'approve') throw new WorkflowError(`${run.id} is not at a gate`);
        const who = agentSession(env);
        if (who) throw new WorkflowError(`this is ${who}: an approval is a person's. Ask them to run it in their own terminal.`);
        finishStep(root, run, 'done', 'person', text || 'approved');
        showStep(io, run);
        return 0;
      }
      case 'skip': {
        const { run, text } = target(rest);
        if (!text) throw new WorkflowError('say why it is skipped');
        const kind = run.steps[current(run)]?.kind;
        if ((kind === 'approve' || kind === 'command') && agentSession(env)) throw new WorkflowError('only a person can skip a gate or a check');
        finishStep(root, run, 'skipped', agentSession(env) ? 'agent' : 'person', text);
        showStep(io, run);
        return 0;
      }
      case 'back': {
        const [stepId, ...words] = rest;
        const { run, text } = target(words);
        redo(root, run, stepId ?? '');
        if (text) { const r = run.records[current(run)]!; r.note = `${r.note ?? ''}\nSent back: ${text.slice(0, 1000)}`.trim(); saveRun(root, run); }
        showStep(io, run);
        return 0;
      }
      case 'stop': {
        const { run, text } = target(rest);
        run.stopped = text.slice(0, 500) || 'stopped by hand';
        saveRun(root, run);
        io.out(`Stopped ${run.id}.`);
        return 0;
      }
      case 'run': {
        const { run } = target(rest);
        if (!isOpen(run)) { showStep(io, run); return 0; }
        return await drive(root, from, io, run, flags.has('--edit'));
      }
      default:
        io.out(WORKFLOW_USAGE);
        return 2;
    }
  } catch (e) {
    if (!(e instanceof WorkflowError)) throw e;
    io.out(e.message);
    return 1;
  }
}
