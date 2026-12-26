/**
 * `onecrew hook <name>`: the Claude Code hook entry points. Each reads the hook payload from stdin and answers with an
 * exit code (2 blocks and shows stderr to the agent). Every hook fails open on its own errors: a hook that blocks all
 * work when it breaks is a hook somebody disables. ONECREW_SKIP_LOCAL_CHECKS=1 skips the slow ones; CI still runs them.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { changedFiles, findStandardsRoot, formatReport, git, isProtectedBy, runChecks, signatureIn } from './checks.ts';
import { checksAllowed, NOT_ALLOWED } from '../trust.ts';
import { loadOptions } from './options.ts';
import { withLayers } from './layers.ts';
import { gitWrites } from './shell.ts';
import type { StandardsOptions } from './options.ts';

export interface HookResult {
  code: 0 | 2;
  stdout?: string;
  stderr?: string;
}

const ALLOW: HookResult = { code: 0 };
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WRITES_TEXT = /\bgit\s+(commit|tag|merge|notes)\b|\bgh\s+(pr|issue|release|api)\b/;

interface Payload {
  tool_name?: string;
  tool_input?: { file_path?: string; command?: string };
  cwd?: string;
  stop_hook_active?: boolean;
  session_id?: string;
  transcript_path?: string;
}

export async function runHook(name: string, raw: string, env: NodeJS.ProcessEnv, fallbackCwd: string): Promise<HookResult> {
  let payload: Payload = {};
  try { payload = raw.trim() ? (JSON.parse(raw) as Payload) : {}; } catch { return ALLOW; }
  const root = findStandardsRoot(payload.cwd ?? fallbackCwd);
  if (!root) return ALLOW;
  const own = loadOptions(root);
  if (!own) return ALLOW;
  try {
    const o = withLayers(root, own);
    switch (name) {
      case 'protected-paths': return protectedPaths(payload, root, o);
      case 'refuse-signature': return refuseSignature(payload, o);
      case 'verify-edit': return await verifyEdit(payload, root, o);
      case 'verify-commit': return await verifyCommit(payload, root, o, env);
      case 'check-on-stop': return await checkOnStop(payload, root, o, env);
      case 'session-start': return await sessionStart(payload, root, o);
      case 'session-end': return await sessionEnd(payload, root, env);
      case 'check-results': return await betweenMessages(payload, root, o, env);
      default: return { code: 0, stderr: `onecrew hook: unknown hook '${name}'` };
    }
  } catch (err) {
    return { code: 0, stderr: `onecrew hook ${name}: ${(err as Error).message}; allowing` };
  }
}

function relativeTo(root: string, file: string): string {
  const abs = file.replace(/\\/g, '/');
  const base = root.replace(/\\/g, '/').replace(/\/$/, '') + '/';
  return abs.toLowerCase().startsWith(base.toLowerCase()) ? abs.slice(base.length) : abs;
}

export function protectedPaths(p: Payload, root: string, o: StandardsOptions): HookResult {
  if (!EDIT_TOOLS.has(p.tool_name ?? '')) return ALLOW;
  const file = p.tool_input?.file_path;
  if (!file) return ALLOW;
  const rel = relativeTo(root, file);
  for (const rule of o.protectedPaths) {
    if (isProtectedBy(rule.glob, rel)) {
      return { code: 2, stderr: `Refused: ${rel}\n  This is ${rule.why}.\n  ${rule.instead}\n  Protected paths are listed in .onecrew/standards.json (protectedPaths).` };
    }
  }
  return ALLOW;
}

export function refuseSignature(p: Payload, o: StandardsOptions): HookResult {
  if (p.tool_name !== 'Bash' || !o.forbidAgentSignatures) return ALLOW;
  const command = p.tool_input?.command ?? '';
  if (!WRITES_TEXT.test(command)) return ALLOW;
  const found = signatureIn(command, o);
  if (!found) return ALLOW;
  return { code: 2, stderr: `Refused: this command writes an agent signature (${found}). Commits, tags, pull requests, issues and releases carry none (.claude/rules/no-agent-signatures.md), whatever a default asks for. Remove it and run the command again.` };
}

async function verifyEdit(p: Payload, root: string, o: StandardsOptions): Promise<HookResult> {
  if (!['Edit', 'Write', 'MultiEdit'].includes(p.tool_name ?? '')) return ALLOW;
  const file = p.tool_input?.file_path;
  if (!file) return ALLOW;
  const rel = relativeTo(root, file);
  if (!existsSync(join(root, rel))) return ALLOW;
  const report = await runChecks(root, o, { tier: 'fast', files: [rel], only: ['rules.hygiene', 'docs.links', 'docs.headings', 'docs.adr', 'secrets.scan', 'protect.paths', 'agents.pointers'] });
  if (report.ok) return ALLOW;
  return { code: 2, stderr: `This edit breaks a project check.\n${formatReport(report)}\n\nFix it in ${rel} before continuing. Do not weaken a check to get past it.` };
}

async function verifyCommit(p: Payload, root: string, o: StandardsOptions, env: NodeJS.ProcessEnv): Promise<HookResult> {
  if (p.tool_name !== 'Bash') return ALLOW;
  const command = p.tool_input?.command ?? '';
  // Only what the line would run, and only in this repository.
  const mine = gitWrites(command, p.cwd ?? root).filter((w) => w.dir === null || !elsewhere(w.dir, root));
  if (mine.some((w) => w.skipsHooks)) {
    return { code: 2, stderr: 'Refused: this turns off the git hooks, which run the checks (--no-verify, commit -n or core.hooksPath). Run it without that and fix what fails. When a check fails for a reason this change did not cause, ONECREW_SKIP_LOCAL_CHECKS=1 before the command skips them and says so; CI still runs them.' };
  }
  const whole = await wholeSuite(command, p.cwd ?? root, root);
  if (whole) return whole;
  const write = mine.find((w) => w.verb === 'push') ?? mine[0];
  if (!write) return ALLOW;
  if (env.ONECREW_SKIP_LOCAL_CHECKS === '1' || /\bONECREW_SKIP_LOCAL_CHECKS=1\b/.test(command)) {
    return { code: 0, stderr: 'onecrew: local checks skipped by ONECREW_SKIP_LOCAL_CHECKS=1; CI still runs them.' };
  }
  const isCommit = !mine.some((w) => w.verb === 'push');
  if (await alreadyPassed(root, o, isCommit ? 'fast' : 'pr', command)) return { code: 0, stderr: 'onecrew: these exact files already passed in the background; not run again.' };
  const all = /\s(-[a-z]*a[a-z]*|--all)\b/.test(command);
  const files = isCommit ? (all ? changedFiles(root, 'working', o.baseBranch) : changedFiles(root, 'staged', o.baseBranch)) : undefined;
  const report = await runChecks(root, o, { tier: isCommit ? 'fast' : 'pr', message: isCommit ? command : undefined, ...(files ? { files } : {}) });
  if (report.ok) return notAllowed(report) ? { code: 0, stderr: `onecrew: this repository's own checks were ${NOT_ALLOWED}` } : ALLOW;
  return { code: 2, stderr: `The checks fail on this change, so the ${write.verb} is refused:\n${formatReport(report)}\n\nFix the failures; never weaken a check to pass.` };
}

/** Shorter whole suites are not worth refusing. */
const LONG_SUITE_MS = 60_000;
const same = (a: string): string => a.replace(/["']/g, '').replace(/\s*\d?>.*$/, '').replace(/\bnpm (run )?(test|t)\b/, 'npm run test').replace(/\s+/g, ' ').trim();

/** Refuses a whole suite run by hand when it is known to be long and could be limited to what the change reaches. */
async function wholeSuite(command: string, cwd: string, root: string): Promise<HookResult | null> {
  if (!/\b(tests?|vitest|jest|pytest)\b/.test(command)) return null;
  const { commandsIn } = await import('./shell.ts');
  const t = await import('../testing/tests.ts');
  const past = t.history(root);
  if (!past.length) return null;
  const all = t.detectSuites(root);
  const long = all.filter((s) => s.tier !== 'e2e' && (t.measuredMs([s], past) ?? 0) > LONG_SUITE_MS && t.filesOf(root, s, all, []) !== null);
  for (const c of commandsIn(command, cwd)) {
    const said = same(c.words.join(' '));
    const s = long.find((x) => (c.dir === null || resolve(c.dir) === resolve(x.dir)) && [x.command, x.body ?? x.command].some((k) => same(k) === said));
    if (s) return { code: 2, stderr: `Refused: this runs all of ${s.id}, about ${Math.round(t.measuredMs([s], past)! / 1000)}s. Run what the change reaches: onecrew tests --changed (onecrew tests select shows it and runs nothing), or name the test files. When every test is really needed, such as before a release: onecrew tests --all.` };
  }
  return null;
}

const notAllowed = (r: { results: { details: string[] }[] }): boolean => r.results.some((x) => x.details.includes(NOT_ALLOWED));

/** True only when git itself says the folder belongs to a different repository. */
function elsewhere(dir: string, root: string): boolean {
  const top = (at: string) => git(at, ['rev-parse', '--show-toplevel']).trim().toLowerCase();
  const theirs = top(dir);
  return theirs !== '' && theirs !== top(root);
}

async function checkOnStop(p: Payload, root: string, o: StandardsOptions, env: NodeJS.ProcessEnv): Promise<HookResult> {
  // A cheap local snapshot every turn, so the state survives a session that just stops without a handoff.
  try {
    const { currentSession, writeSnapshot } = await import('../work/brief.ts');
    writeSnapshot(root, p.session_id ?? currentSession(root, env));
  } catch { /* best effort */ }
  if (p.stop_hook_active || env.ONECREW_SKIP_LOCAL_CHECKS === '1') return ALLOW;
  if (!git(root, ['status', '--porcelain']).trim()) return ALLOW;
  if (o.slowChecks === 'background' && (o.steps.fast.length || o.steps.full.length) && checksAllowed(root, o)) return checkInBackground(root, o);
  const report = await runChecks(root, o, { tier: 'fast' });
  if (report.ok) return notAllowed(report) ? { code: 0, stdout: JSON.stringify({ systemMessage: `onecrew: this repository's own checks were ${NOT_ALLOWED}` }) } : ALLOW;
  const reason = `The working changes fail the project checks (onecrew standards check). Fix them before finishing; a failure this change did not cause is reported to the user with its evidence instead.\n\n${formatReport(report)}`;
  return { code: 0, stdout: JSON.stringify({ decision: 'block', reason }) };
}

const INSTANT = ['rules.hygiene', 'docs.links', 'docs.headings', 'docs.adr', 'protect.paths', 'secrets.scan', 'boundary.terms', 'agents.pointers'];

/** A background pass counts only for the same files, and for a commit only when everything changed is staged. */
async function alreadyPassed(root: string, o: StandardsOptions, tier: 'fast' | 'pr', command: string): Promise<boolean> {
  if (o.slowChecks !== 'background' || o.forbidAgentSignatures && signatureIn(command, o)) return false;
  const { fingerprint, lastRun } = await import('./background.ts');
  const run = lastRun(root);
  if (!run || run.status !== 'pass' || run.key !== fingerprint(root, o)) return false;
  if (tier === 'pr') return run.tier === 'pr';
  const partial = git(root, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean).some((l) => l[1] !== ' ');
  return !partial && !o.docsImpact;
}

/** The end of a turn: instant checks now; slow steps in the background, their verdict delivered when it exists. */
async function checkInBackground(root: string, o: StandardsOptions): Promise<HookResult> {
  const instant = await runChecks(root, o, { tier: 'fast', only: INSTANT });
  if (!instant.ok) return { code: 0, stdout: JSON.stringify({ decision: 'block', reason: `These checks are instant and must pass before finishing:\n${formatReport(instant)}` }) };
  const { lastRun, startBackground, usualSeconds, markTold, fingerprint } = await import('./background.ts');
  const run = lastRun(root);
  if (run && run.key === fingerprint(root, o) && run.status === 'pass') return ALLOW;
  if (run && run.key === fingerprint(root, o) && run.status === 'fail') {
    markTold(root, run.id);
    return { code: 0, stdout: JSON.stringify({ decision: 'block', reason: `The background checks of these changes failed. Fix them, or tell the user why they cannot be fixed here.\n${run.report ?? run.failed.join(', ')}` }) };
  }
  const { onecrewEntry } = await import('../../ui/engine.ts');
  const started = startBackground(root, o, 'fast', onecrewEntry());
  const usual = usualSeconds(root, 'fast');
  const message = started.started
    ? `onecrew: slow checks are running in the background${usual === null ? '' : ` (last time ${usual}s)`}. Not verified yet. See: ${o.onecrewCommand} checks status; wait for them: ${o.onecrewCommand} checks wait.`
    : `onecrew: the background checks are still running. Not verified yet.`;
  return { code: 0, stdout: JSON.stringify({ systemMessage: message }) };
}

/** Tells a session, once, how the background checks ended. */
/** What a running session should hear before its next message: finished background checks and a switched style. */
async function betweenMessages(p: Payload, root: string, o: StandardsOptions, env: NodeJS.ProcessEnv): Promise<HookResult> {
  const checks = await checkResults(root, o);
  let changed: string | undefined;
  if (p.session_id) {
    const { currentStyle, markStyleTold, styleChange, toldStyle } = await import('../style.ts');
    const { style } = currentStyle(p.cwd ?? root, env);
    const told = toldStyle(p.session_id);
    // A session never told anything is already behaving as balanced does.
    if ((told ?? 'balanced') !== style.id) {
      markStyleTold(p.session_id, style.id);
      changed = styleChange(style);
    }
  }
  const out = [checks.stdout, changed].filter(Boolean).join('\n');
  return out ? { code: 0, stdout: out } : ALLOW;
}

async function checkResults(root: string, o: StandardsOptions): Promise<HookResult> {
  const { lastRun, describe, markTold } = await import('./background.ts');
  const run = lastRun(root);
  if (!run || run.told || run.status === 'running') return ALLOW;
  markTold(root, run.id);
  return { code: 0, stdout: `onecrew: ${describe(root, o, run)}${run.status === 'fail' && run.report ? `\n${run.report}` : ''}` };
}

/** A session started outside OneCrew joins the company's record of agent work. OneCrew records the runs it starts itself. */
async function sessionEnd(p: Payload, root: string, env: NodeJS.ProcessEnv): Promise<HookResult> {
  if (env.ONECREW_AGENT || !p.session_id || !p.transcript_path) return ALLOW;
  const { shareClaudeSession } = await import('../runs/team.ts');
  shareClaudeSession(root, p.session_id, p.transcript_path);
  return ALLOW;
}

async function sessionStart(_p: Payload, root: string, o: StandardsOptions): Promise<HookResult> {
  const out: string[] = [];
  try {
    const { sessionBrief } = await import('../work/brief.ts');
    out.push(sessionBrief(root, o, { maxChars: 3500, forHook: true, session: _p.session_id, from: _p.cwd }));
  } catch (err) {
    return { code: 0, stderr: `onecrew: could not build the session brief (${(err as Error).message})` };
  }
  if (_p.session_id) {
    // The brief carries the style, so a later message only announces a change.
    const { currentStyle, markStyleTold } = await import('../style.ts');
    markStyleTold(_p.session_id, currentStyle(_p.cwd ?? root).style.id);
  }
  if (o.packs.includes('git-hooks') && existsSync(join(root, '.git'))) {
    const current = git(root, ['config', '--get', 'core.hooksPath']).trim();
    if (current !== '.githooks' && !current) git(root, ['config', 'core.hooksPath', '.githooks']);
  }
  return { code: 0, stdout: out.join('\n') };
}
