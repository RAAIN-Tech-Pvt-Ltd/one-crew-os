/**
 * The prebuilt toolbox. Every tool reads real state (files, git, tool output) and reports rows with evidence; a tool
 * that is not installed or a check that could not run is `skip`, never `pass`. Nothing here changes the repository
 * except `pause`, which writes the handoff.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
import { changedFiles, findSecrets, git, paths, runChecks } from '../standards/checks.ts';
import type { RunReport } from '../standards/checks.ts';
import { PACKS, defaultOptions } from '../standards/options.ts';
import type { StandardsOptions } from '../standards/options.ts';
import { onecrewHooks, missingHooks, standardsStatus } from '../standards/install.ts';
import { renderTemplates } from '../standards/templates.ts';
import { checkDiscovery } from '../standards/discovery.ts';
import { clean } from '../work/model.ts';
import { lastChecks, recordCheck, repoFacts, sessionBrief, storeFor, theirs, writeHandoff } from '../work/brief.ts';
import { isQuiet } from '../work/store.ts';
import type { Report, Row } from './report.ts';
import { tryRun } from './report.ts';

export interface ToolCtx {
  root: string;
  o: StandardsOptions | null;
  session: string;
  agent: string;
  now?: number;
  /** The projects the kit's files were written for, as the installer names them. */
  projects?: { name: string; dir: string }[];
}

const opts = (c: ToolCtx): StandardsOptions => c.o ?? defaultOptions('project');

function tracked(root: string): string[] {
  const out = paths(root, ['ls-files']);
  if (out.length) return out;
  const files: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try { names = readdirSync(join(root, dir)); } catch { return; }
    for (const n of names) {
      if (['node_modules', '.git', 'dist', 'out', '.venv'].includes(n)) continue;
      const rel = dir ? `${dir}/${n}` : n;
      try { statSync(join(root, rel)).isDirectory() ? walk(rel) : files.push(rel); } catch { /* skip */ }
    }
  };
  walk('');
  return files;
}

const text = (root: string, f: string, max = 500_000): string | null => {
  try { return statSync(join(root, f)).size > max ? null : readFileSync(join(root, f), 'utf8'); } catch { return null; }
};

// ---- pause ---------------------------------------------------------------------------------------------------------

export interface PauseInput {
  summary?: string;
  next?: string[];
  blockers?: string[];
  decisions?: string[];
  release?: boolean;
  noCheck?: boolean;
}

/** Wraps up the current task so the next session can continue it: checks, handoff, and what is still missing. */
export async function pause(c: ToolCtx, input: PauseInput): Promise<Report> {
  const rows: Row[] = [];
  const o = opts(c);
  const store = storeFor(c.root, o);
  if (!input.noCheck && c.o) {
    const rep: RunReport = await runChecks(c.root, o, { tier: 'fast' });
    recordCheck(c.root, rep);
    const failed = rep.results.filter((r) => r.status === 'fail');
    rows.push(failed.length
      ? { level: 'warn', label: 'checks fail on the working changes', detail: failed.map((r) => r.id).join(', '), fix: 'the handoff records this; fix before the next session relies on the work' }
      : { level: 'pass', label: 'fast checks pass', detail: `${rep.results.filter((r) => r.status === 'pass').length} passed, ${rep.results.filter((r) => r.status === 'skip').length} skipped` });
  } else rows.push({ level: 'skip', label: 'checks', detail: c.o ? 'skipped by --no-check' : 'no standards kit installed' });
  const h = writeHandoff(c.root, store, c.session, { ...input, agent: c.agent });
  rows.push({ level: 'pass', label: 'handoff written', detail: `${store.handoffMd}` });
  rows.push({ level: 'info', label: 'measured', detail: `branch ${h.facts.branch} at ${h.facts.head}; ${h.facts.dirty.length} uncommitted; last checks ${h.facts.lastChecks}` });
  if (!input.summary) rows.push({ level: 'warn', label: 'no summary', detail: 'the next session gets the measured facts only', fix: 'onecrew pause --summary "<what you did and found>"' });
  if (!(input.next?.length)) rows.push({ level: 'warn', label: 'no next step', detail: 'say what to do next', fix: 'onecrew pause --next "<next step>"' });
  const left = theirs(h.facts.dirty, o.workDir);
  if (left.length) rows.push({ level: 'warn', label: `${left.length} uncommitted file(s)`, detail: left.slice(0, 5).join(', '), fix: 'commit or say in the summary why they are left' });
  const q = store.exists() ? store.load() : null;
  const mine = q ? Object.values(q.items).find((i) => i.claim?.session === c.session) : undefined;
  rows.push(mine
    ? { level: 'info', label: `item ${mine.id} ${input.release ? 'released' : 'still held by this session'}`, detail: mine.title }
    : { level: 'info', label: 'no item held', detail: 'the handoff is not attached to an item' });
  return { title: 'pause', rows };
}

// ---- governance ---------------------------------------------------------------------------------------------------

/** Is the governance system itself intact: files present, hooks wired, nothing quietly removed? */
/**
 * A wired hook still tells a new session nothing if its command cannot be found or the brief cannot be built. Both are
 * checked without running anything the repository names.
 */
function briefArrives(root: string, o: StandardsOptions): Row {
  const [program = '', script] = o.onecrewCommand.trim().split(/\s+/);
  const names = process.platform === 'win32' ? [`${program}.cmd`, `${program}.exe`, `${program}.bat`] : [program];
  const found = script
    ? existsSync(join(root, script))
    : (process.env.PATH ?? process.env.Path ?? '').split(delimiter).some((dir) => dir && names.some((n) => existsSync(join(dir, n))));
  if (!found) return { level: 'warn', label: 'a new session would not receive its brief', detail: `'${o.onecrewCommand}' cannot be found here, so the session-start hook does nothing`, fix: 'put the command on your PATH (npm link in the OneCrew OS folder), then open a new terminal' };
  try {
    const brief = sessionBrief(root, o, { maxChars: 3500, forHook: true });
    return brief.includes('session brief')
      ? { level: 'pass', label: 'a new session receives its brief', detail: `${brief.length} characters, command found` }
      : { level: 'warn', label: 'the session brief is empty', detail: 'a new session would learn nothing from it', fix: 'onecrew resume' };
  } catch (e) {
    return { level: 'warn', label: 'the session brief cannot be built', detail: (e as Error).message.split(/\r?\n/)[0], fix: 'onecrew resume' };
  }
}

export function governance(c: ToolCtx): Report {
  const rows: Row[] = [];
  if (!c.o) return { title: 'governance', rows: [{ level: 'skip', label: 'standards kit', detail: 'not installed', fix: 'onecrew setup, or onecrew standards install' }] };
  const o = c.o;
  const { rows: files, lock } = standardsStatus(c.root, o, c.projects);
  if (!lock) rows.push({ level: 'fail', label: 'lock file', detail: 'missing', fix: 'onecrew standards install' });
  const missing = files.filter((f) => f.state === 'missing');
  const modified = files.filter((f) => f.state === 'modified');
  const outdated = files.filter((f) => f.state === 'outdated');
  rows.push(missing.length ? { level: 'fail', label: `${missing.length} governance file(s) were removed`, detail: missing.slice(0, 5).map((f) => f.path).join(', '), fix: 'restore from git, or run: onecrew standards install' } : { level: 'pass', label: 'every governance file present', detail: `${files.length} tracked` });
  rows.push(modified.length ? { level: 'info', label: `${modified.length} file(s) changed by you since onecrew wrote them`, detail: 'kept as yours; onecrew never overwrites them' } : { level: 'pass', label: 'no governance file edited' });
  if (outdated.length) rows.push({ level: 'info', label: `${outdated.length} file(s) have a newer kit version`, fix: 'onecrew standards update' });
  if (o.packs.includes('agent-hooks')) {
    let settings: { hooks?: Record<string, { hooks?: { command?: string }[] }[]> } = {};
    try { settings = JSON.parse(readFileSync(join(c.root, '.claude', 'settings.json'), 'utf8')); } catch { /* handled below */ }
    const wanted = Object.values(onecrewHooks(o)).flatMap((entries) => entries.flatMap((e) => e.hooks)).length;
    const absent = missingHooks(settings, o);
    if (!absent.length && onecrewHooks(o).SessionStart) rows.push(briefArrives(c.root, o));
    rows.push(absent.length ? { level: 'fail', label: `${absent.length} agent hook(s) are not wired`, detail: absent.join('; '), fix: 'onecrew standards update (puts the missing hooks back and keeps your own)' } : { level: 'pass', label: 'agent hooks wired', detail: `${wanted} hook(s) in .claude/settings.json` });
  }
  if (o.agentPointers) {
    const blind = checkDiscovery(c.root, o.agents).filter((p) => !p.ok);
    rows.push(blind.length
      ? { level: 'fail', label: 'coding agents are not told what onecrew added', detail: blind.map((p) => `${p.agent} (${p.file})`).join(', '), fix: 'onecrew standards update' }
      : { level: 'pass', label: 'every agent is pointed to the inventory', detail: '.onecrew/README.md' });
  }
  if (o.packs.includes('git-hooks')) {
    const path = git(c.root, ['config', '--get', 'core.hooksPath']).trim();
    rows.push(path === '.githooks' ? { level: 'pass', label: 'git hooks active', detail: 'core.hooksPath = .githooks' } : { level: 'warn', label: 'git hooks written but not active', detail: path ? `core.hooksPath is ${path}` : 'core.hooksPath is not set', fix: 'if another tool owns your hooks, call onecrew standards check from it; otherwise: git config core.hooksPath .githooks' });
  }
  if (o.packs.includes('ci')) rows.push(existsSync(join(c.root, '.github', 'workflows', 'onecrew-checks.yml')) ? { level: 'pass', label: 'CI workflow present' } : { level: 'fail', label: 'CI workflow missing', fix: 'onecrew standards install' });
  if (!o.protectedPaths.length) rows.push({ level: 'warn', label: 'no protected paths configured', fix: 'add protectedPaths to .onecrew/standards.json' });
  if (process.env.ONECREW_SKIP_LOCAL_CHECKS === '1') rows.push({ level: 'warn', label: 'ONECREW_SKIP_LOCAL_CHECKS=1 is set in this environment', detail: 'local checks are being skipped; CI still runs them', fix: 'unset it' });
  rows.push(o.steps.fast.length || o.steps.full.length ? { level: 'pass', label: 'your own check steps configured', detail: `${o.steps.fast.length} fast, ${o.steps.full.length} full, ${o.steps.pr.length} pr` } : { level: 'warn', label: 'no format/lint/type/test steps configured', detail: 'only the built-in checks run', fix: 'onecrew standards set steps' });
  const unknown = o.packs.filter((p) => !PACKS.some((x) => x.id === p));
  if (unknown.length) rows.push({ level: 'fail', label: `unknown pack(s): ${unknown.join(', ')}` });
  void renderTemplates;
  return { title: 'governance', rows };
}

// ---- audit --------------------------------------------------------------------------------------------------------

/** Repository hygiene with evidence, shaped by OpenSSF Scorecard and dependency-audit practice. */
export async function audit(c: ToolCtx): Promise<Report> {
  const rows: Row[] = [];
  const files = tracked(c.root);
  const has = (re: RegExp) => files.some((f) => re.test(f));
  const lower = new Set(files.map((f) => f.toLowerCase()));

  rows.push(lower.has('license') || lower.has('license.md') || lower.has('license.txt') || has(/^licen[cs]e/i) ? { level: 'pass', label: 'license present' } : { level: 'warn', label: 'no license file', fix: 'add a LICENSE so others know what they may do' });
  rows.push(has(/(^|\/)security\.md$/i) ? { level: 'pass', label: 'SECURITY.md present' } : { level: 'warn', label: 'no SECURITY.md', fix: 'say how to report a vulnerability' });
  rows.push(has(/(^|\/)readme(\.md)?$/i) ? { level: 'pass', label: 'README present' } : { level: 'warn', label: 'no README' });
  const gi = text(c.root, '.gitignore') ?? '';
  rows.push(/(^|\n)\.env\b/.test(gi) || /(^|\n)\*\.env/.test(gi) ? { level: 'pass', label: '.gitignore covers .env files' } : { level: 'warn', label: '.gitignore does not mention .env', fix: 'add .env and .env.* (keep .env.example)' });
  const envFiles = files.filter((f) => /(^|\/)\.env(\.[a-z]+)?$/i.test(f) && !/example|sample|template/i.test(f));
  rows.push(envFiles.length ? { level: 'fail', label: `${envFiles.length} .env file(s) are committed`, detail: envFiles.slice(0, 4).join(', '), fix: 'remove them from git and rotate any secret they held' } : { level: 'pass', label: 'no .env file is committed' });

  let hits = 0; let scanned = 0; const where: string[] = [];
  for (const f of files) {
    const t = text(c.root, f, 1_500_000);
    if (t === null || t.includes('\u0000')) continue;
    scanned++;
    const found = findSecrets(t);
    if (found.length) { hits += found.length; if (where.length < 4) where.push(`${f} (${found[0]})`); }
  }
  rows.push(hits ? { level: 'fail', label: `${hits} possible secret(s) in tracked files`, detail: where.join(', '), fix: 'rotate the secret, then remove it from the file and history' } : { level: 'pass', label: 'no high-confidence secret in tracked files', detail: `${scanned} files scanned` });

  const big = files.filter((f) => { try { return statSync(join(c.root, f)).size > 5_000_000; } catch { return false; } });
  rows.push(big.length ? { level: 'warn', label: `${big.length} tracked file(s) over 5 MB`, detail: big.slice(0, 3).join(', '), fix: 'use git LFS or keep them out of the repository' } : { level: 'pass', label: 'no oversized tracked file' });

  rows.push(has(/^\.github\/(dependabot\.ya?ml)$/) || has(/(^|\/)renovate(\.json5?|rc)?$/) ? { level: 'pass', label: 'dependency update tool configured' } : { level: 'warn', label: 'no dependabot or renovate config', fix: 'automate dependency updates' });
  rows.push(has(/^\.github\/workflows\/.+\.ya?ml$/) || has(/(^|\/)(\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$/) ? { level: 'pass', label: 'CI configured' } : { level: 'warn', label: 'no CI configuration found' });

  for (const r of await dependencyAudits(c.root, files)) rows.push(r);

  const gh = await tryRun('gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'], c.root, 20_000);
  if (!gh.found) rows.push({ level: 'skip', label: 'branch protection', detail: 'gh CLI not installed', fix: 'install and log in to gh to check it' });
  else if (gh.code !== 0) rows.push({ level: 'skip', label: 'branch protection', detail: 'gh could not read this repository (not logged in or not on GitHub)' });
  else {
    try {
      const repo = JSON.parse(gh.out) as { nameWithOwner: string; defaultBranchRef?: { name: string } };
      const prot = await tryRun('gh', ['api', `repos/${repo.nameWithOwner}/branches/${repo.defaultBranchRef?.name ?? 'main'}/protection`], c.root, 20_000);
      rows.push(prot.code === 0 ? { level: 'pass', label: `branch protection on ${repo.defaultBranchRef?.name}` } : { level: 'warn', label: `no branch protection on ${repo.defaultBranchRef?.name ?? 'the default branch'} (or no permission to read it)`, fix: 'require reviews and checks before merge' });
    } catch { rows.push({ level: 'skip', label: 'branch protection', detail: 'unreadable gh output' }); }
  }

  const facts = repoFacts(c.root);
  rows.push(!facts.upstream ? { level: 'info', label: `${facts.branch} has no upstream`, detail: 'its commits are only on this computer' } : facts.ahead ? { level: 'info', label: `${facts.ahead} commit(s) not pushed` } : { level: 'pass', label: 'nothing unpushed' });
  if (facts.behind) rows.push({ level: 'warn', label: `${facts.behind} commit(s) behind upstream`, fix: 'git pull --rebase' });

  if (c.o) {
    const rep = await runChecks(c.root, c.o, { tier: 'full', noCache: true });
    recordCheck(c.root, rep);
    const failed = rep.results.filter((r) => r.status === 'fail');
    rows.push(failed.length ? { level: 'fail', label: 'project checks fail', detail: failed.map((r) => r.id).join(', '), fix: 'onecrew standards check --tier full' } : { level: 'pass', label: 'project checks pass', detail: `${rep.results.filter((r) => r.status === 'pass').length} passed, ${rep.results.filter((r) => r.status === 'skip').length} skipped` });
    for (const g of governance(c).rows.filter((r) => r.level === 'fail' || r.level === 'warn')) rows.push({ ...g, label: `governance: ${g.label}` });
  } else rows.push({ level: 'info', label: 'standards kit not installed', fix: 'onecrew setup adds rules, hooks and checks' });

  const store = storeFor(c.root, c.o);
  if (store.exists()) {
    const broken = store.verifyJournal();
    rows.push(broken ? { level: 'fail', label: 'work journal was tampered with', detail: `line ${broken.line} ${broken.why}` } : { level: 'pass', label: 'work journal intact' });
    const q = store.load();
    const quiet = Object.values(q.items).filter((i) => isQuiet(i, c.now ?? Date.now()));
    if (quiet.length) rows.push({ level: 'warn', label: `${quiet.length} held but quiet`, detail: quiet.map((i) => i.id).join(', '), fix: 'onecrew work release <id>, or work start <id> --take' });
  }
  return { title: 'audit', rows, notes: ['Evidence only: a row says what was read or run. Rows marked skip did not run.'] };
}

async function dependencyAudits(root: string, files: string[]): Promise<Row[]> {
  const rows: Row[] = [];
  const dirs = (re: RegExp) => [...new Set(files.filter((f) => re.test(f)).map((f) => f.split('/').slice(0, -1).join('/')))].slice(0, 6);
  for (const dir of dirs(/(^|\/)package-lock\.json$/)) {
    const label = `npm audit${dir ? ` (${dir})` : ''}`;
    const r = await tryRun('npm', ['audit', '--json', '--audit-level=high'], join(root, dir), 90_000);
    if (!r.found) { rows.push({ level: 'skip', label, detail: 'npm not installed' }); continue; }
    try {
      const v = (JSON.parse(r.out) as { metadata?: { vulnerabilities?: Record<string, number> }; error?: unknown }).metadata?.vulnerabilities;
      if (!v) { rows.push({ level: 'skip', label, detail: 'no result (offline or registry unavailable)' }); continue; }
      const bad = (v.high ?? 0) + (v.critical ?? 0);
      rows.push(bad ? { level: 'fail', label, detail: `${v.critical ?? 0} critical, ${v.high ?? 0} high, ${v.moderate ?? 0} moderate`, fix: 'npm audit fix, or update the affected packages' } : { level: 'pass', label, detail: `${v.moderate ?? 0} moderate, ${v.low ?? 0} low, none high or critical` });
    } catch { rows.push({ level: 'skip', label, detail: 'unreadable npm output' }); }
  }
  for (const dir of dirs(/(^|\/)(requirements\.txt|uv\.lock|poetry\.lock)$/)) {
    const r = await tryRun('pip-audit', [], join(root, dir), 120_000);
    rows.push(!r.found ? { level: 'skip', label: `pip-audit${dir ? ` (${dir})` : ''}`, detail: 'pip-audit not installed', fix: 'pipx install pip-audit' } : r.code === 0 ? { level: 'pass', label: `pip-audit${dir ? ` (${dir})` : ''}` } : { level: 'fail', label: `pip-audit${dir ? ` (${dir})` : ''}`, detail: r.out.trim().split('\n').slice(-3).join(' | ') });
  }
  for (const dir of dirs(/(^|\/)Cargo\.lock$/)) {
    const r = await tryRun('cargo', ['audit'], join(root, dir), 120_000);
    rows.push(!r.found || /no such command/i.test(r.out) ? { level: 'skip', label: 'cargo audit', detail: 'cargo-audit not installed' } : r.code === 0 ? { level: 'pass', label: 'cargo audit' } : { level: 'fail', label: 'cargo audit', detail: r.out.trim().split('\n').slice(-3).join(' | ') });
  }
  for (const dir of dirs(/(^|\/)go\.sum$/)) {
    const r = await tryRun('govulncheck', ['./...'], join(root, dir), 120_000);
    rows.push(!r.found ? { level: 'skip', label: 'govulncheck', detail: 'govulncheck not installed' } : r.code === 0 ? { level: 'pass', label: 'govulncheck' } : { level: 'fail', label: 'govulncheck', detail: r.out.trim().split('\n').slice(-3).join(' | ') });
  }
  if (!rows.length) rows.push({ level: 'info', label: 'dependency audit', detail: 'no lockfile found (npm, pip, cargo, go)' });
  return rows;
}

// ---- review -------------------------------------------------------------------------------------------------------

const TEST_FILE = /(^|\/)(tests?|__tests__|e2e|spec)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$|Tests?\.(cs|java|kt)$/i;
const RISKY: [RegExp, string][] = [
  [/(^|\/)(migrations?|alembic)\//i, 'database migration'],
  [/(^|\/)\.github\/workflows\//, 'CI workflow'],
  [/(auth|login|session|permission|rbac|crypto|token|password)/i, 'authentication or access code'],
  [/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum)$/, 'dependency lockfile'],
  [/(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml|k8s\/|terraform\/)/i, 'infrastructure'],
  [/(^|\/)\.claude\/|\.onecrew\/standards/, 'agent or governance configuration'],
];

export async function review(c: ToolCtx, mode: 'working' | 'pr' = 'working'): Promise<Report> {
  const base = opts(c).baseBranch;
  const files = changedFiles(c.root, mode, base);
  const rows: Row[] = [];
  if (!files.length) return { title: 'review', rows: [{ level: 'info', label: 'no changes to review' }] };
  const areas = new Map<string, number>();
  for (const f of files) areas.set(f.split('/')[0] ?? '.', (areas.get(f.split('/')[0] ?? '.') ?? 0) + 1);
  rows.push({ level: 'info', label: `${files.length} changed file(s)`, detail: [...areas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a, n]) => `${a} ${n}`).join(', ') });
  const code = files.filter((f) => !TEST_FILE.test(f) && !/\.(md|txt|json|jsonl|ya?ml|lock)$/i.test(f));
  const tests = files.filter((f) => TEST_FILE.test(f));
  const docs = files.filter((f) => /\.md$/i.test(f) || /(^|\/)\.?docs\//.test(f));
  rows.push(code.length && !tests.length ? { level: 'warn', label: `${code.length} code file(s) changed and no test file did`, fix: 'add the test that fails without the change, or say why none is needed' } : { level: 'pass', label: tests.length ? `${tests.length} test file(s) changed` : 'no code changed' });
  rows.push(code.length && !docs.length ? { level: 'info', label: 'no documentation changed', detail: 'check whether a doc describes the changed behavior' } : { level: 'pass', label: `${docs.length} doc file(s) changed` });
  for (const [re, why] of RISKY) {
    const hit = files.filter((f) => re.test(f));
    if (hit.length) rows.push({ level: 'warn', label: `touches ${why}`, detail: hit.slice(0, 3).join(', '), fix: 'a human should read these' });
  }
  const diff = git(c.root, mode === 'pr' ? ['diff', `origin/${base}...HEAD`, '-U0'] : ['diff', 'HEAD', '-U0']);
  rows.push(...testIntegrity(diff));
  const stat = /(\d+) insertions?\(\+\)/.exec(git(c.root, mode === 'pr' ? ['diff', '--shortstat', `origin/${base}...HEAD`] : ['diff', '--shortstat', 'HEAD']));
  if (stat && Number(stat[1]) > 800) rows.push({ level: 'warn', label: `${stat[1]} lines added`, detail: 'large changes are reviewed badly', fix: 'consider splitting' });
  if (c.o) {
    const rep = await runChecks(c.root, c.o, { tier: 'fast' });
    const failed = rep.results.filter((r) => r.status === 'fail');
    rows.push(failed.length ? { level: 'fail', label: 'checks fail', detail: failed.map((r) => r.id).join(', ') } : { level: 'pass', label: 'fast checks pass', detail: `${rep.results.filter((r) => r.status === 'skip').length} skipped` });
  } else rows.push({ level: 'skip', label: 'checks', detail: 'standards kit not installed' });
  return { title: `review (${mode})`, rows };
}

/** Did the diff make the tests weaker? Deleted tests, skips and `.only` added, assertions removed. */
export function testIntegrity(diff: string): Row[] {
  const rows: Row[] = [];
  let removedTests = 0; let addedTests = 0; const skips: string[] = []; const onlys: string[] = []; let removedAsserts = 0; let addedAsserts = 0;
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
    if (!TEST_FILE.test(file)) continue;
    const added = line.startsWith('+') && !line.startsWith('+++');
    const removed = line.startsWith('-') && !line.startsWith('---');
    if (!added && !removed) continue;
    const body = line.slice(1);
    const isTest = /\b(it|test|describe)\s*\(|^\s*def test_|@Test\b|func Test[A-Z]|#\[test\]/.test(body);
    const isAssert = /\b(expect|assert|should|require\.)\b/.test(body);
    if (isTest) added ? addedTests++ : removedTests++;
    if (isAssert) added ? addedAsserts++ : removedAsserts++;
    if (added && /\b(it|test|describe)\.(skip|todo)\b|\bxit\(|\bxdescribe\(|@pytest\.mark\.(skip|xfail)|@Ignore\b|t\.Skip\(|#\[ignore\]/.test(body)) skips.push(file);
    if (added && /\b(it|test|describe)\.only\b|\bfit\(|\bfdescribe\(/.test(body)) onlys.push(file);
  }
  if (onlys.length) rows.push({ level: 'fail', label: 'a test was focused with .only', detail: [...new Set(onlys)].join(', '), fix: 'remove .only: it silently skips the rest' });
  if (skips.length) rows.push({ level: 'warn', label: 'tests were skipped or marked expected-to-fail', detail: [...new Set(skips)].slice(0, 4).join(', '), fix: 'fix the test or record why in the change' });
  if (removedTests > addedTests) rows.push({ level: 'warn', label: `${removedTests - addedTests} more test(s) removed than added`, fix: 'deleting a test to go green is not a fix' });
  if (removedAsserts > addedAsserts + 3) rows.push({ level: 'warn', label: `${removedAsserts - addedAsserts} more assertion(s) removed than added`, fix: 'check the tests still prove the behavior' });
  if (!rows.length) rows.push({ level: 'pass', label: 'no test was removed, skipped or focused in this diff' });
  return rows;
}

// ---- todos, map, standup ------------------------------------------------------------------------------------------

export function todos(c: ToolCtx): Report {
  const files = tracked(c.root).filter((f) => !/\.(lock|min\.js|map|svg|png|jpg|pdf)$/i.test(f) && !/(^|\/)(package-lock\.json|node_modules)/.test(f));
  const rows: Row[] = [];
  const byFile = new Map<string, { line: number; kind: string; text: string }[]>();
  for (const f of files) {
    const t = text(c.root, f, 400_000);
    if (!t || t.includes('\u0000')) continue;
    t.split(/\r?\n/).forEach((l, i) => {
      const m = /(?:\/\/|#|\/\*|<!--|--|;)\s*(TODO|FIXME|HACK|XXX)\b[:( ]?\s*(.*)$/.exec(l);
      if (m) (byFile.get(f) ?? byFile.set(f, []).get(f))?.push({ line: i + 1, kind: m[1] as string, text: clean((m[2] ?? '').replace(/\*\/|-->/g, ''), 100) });
    });
  }
  const all = [...byFile.entries()].flatMap(([f, xs]) => xs.map((x) => ({ f, ...x })));
  rows.push({ level: all.length ? 'info' : 'pass', label: `${all.length} marker(s) in ${byFile.size} file(s)`, detail: ['TODO', 'FIXME', 'HACK', 'XXX'].map((k) => `${k} ${all.filter((x) => x.kind === k).length}`).join(', ') });
  const bare = all.filter((x) => x.text.length < 6);
  if (bare.length) rows.push({ level: 'warn', label: `${bare.length} marker(s) say nothing about why`, detail: bare.slice(0, 3).map((x) => `${x.f}:${x.line}`).join(', '), fix: 'add the reason and an owner, or delete the marker' });
  for (const x of all.filter((y) => y.kind === 'FIXME' || y.kind === 'HACK').slice(0, 15)) rows.push({ level: 'info', label: `${x.kind} ${x.f}:${x.line}`, detail: x.text });
  rows.push(...markerAges(c.root, all, c.now ?? Date.now()));
  return { title: 'todos', rows };
}

/** How long markers have waited, from git blame. Files not committed yet have no age and are left out. */
function markerAges(root: string, all: { f: string; line: number; kind: string }[], now: number): Row[] {
  const aged: { f: string; line: number; kind: string; days: number }[] = [];
  for (const f of [...new Set(all.map((x) => x.f))].slice(0, 60)) {
    const when = new Map<number, number>();
    const times = new Map<string, number>();
    let sha = '';
    let line = 0;
    for (const l of git(root, ['blame', '--porcelain', '--', f]).split('\n')) {
      const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
      if (head) { sha = head[1] as string; line = Number(head[2]); continue; }
      if (l.startsWith('author-time ')) times.set(sha, Number(l.slice(12)));
      else if (l.startsWith('\t') && !/^0{40}$/.test(sha)) when.set(line, times.get(sha) ?? 0);
    }
    for (const x of all) {
      const t = x.f === f ? when.get(x.line) : undefined;
      if (t) aged.push({ ...x, days: Math.floor((now / 1000 - t) / 86_400) });
    }
  }
  const old = aged.filter((x) => x.days > 180).sort((a, b) => b.days - a.days);
  if (!old.length) return [];
  return [{ level: 'info', label: `${old.length} marker(s) are more than six months old`, detail: old.slice(0, 3).map((x) => `${x.f}:${x.line} ${x.days} days`).join(', ') }];
}

const LANG: Record<string, string> = { '.ts': 'TypeScript', '.tsx': 'TypeScript', '.js': 'JavaScript', '.mjs': 'JavaScript', '.jsx': 'JavaScript', '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.dart': 'Dart', '.php': 'PHP', '.rb': 'Ruby', '.swift': 'Swift', '.sql': 'SQL', '.sh': 'Shell', '.ps1': 'PowerShell', '.md': 'Markdown', '.html': 'HTML', '.css': 'CSS', '.scss': 'CSS', '.yml': 'YAML', '.yaml': 'YAML' };

export function repoMap(c: ToolCtx): Report {
  const files = tracked(c.root);
  const rows: Row[] = [];
  const langs = new Map<string, number>();
  for (const f of files) { const l = LANG[extname(f).toLowerCase()]; if (l) langs.set(l, (langs.get(l) ?? 0) + 1); }
  rows.push({ level: 'info', label: `${files.length} tracked file(s)`, detail: [...langs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l, n]) => `${l} ${n}`).join(', ') });
  const dirs = new Map<string, number>();
  for (const f of files) { const d = f.includes('/') ? f.split('/')[0] as string : '(root)'; dirs.set(d, (dirs.get(d) ?? 0) + 1); }
  rows.push({ level: 'info', label: 'top-level folders', detail: [...dirs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([d, n]) => `${d} ${n}`).join(', ') });
  const manifests = files.filter((f) => /(^|\/)(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|composer\.json|Gemfile|pubspec\.yaml|[^/]+\.csproj|Makefile|justfile)$/.test(f));
  rows.push({ level: 'info', label: `${manifests.length} manifest(s)`, detail: manifests.slice(0, 8).join(', ') });
  const testDirs = [...new Set(files.filter((f) => TEST_FILE.test(f)).map((f) => f.split('/').slice(0, -1).join('/')))];
  rows.push({ level: 'info', label: `${files.filter((f) => TEST_FILE.test(f)).length} test file(s)`, detail: testDirs.slice(0, 5).join(', ') });
  rows.push({ level: 'info', label: 'docs', detail: ['.docs', 'docs', '.changes', '.todo', 'README.md'].filter((d) => files.some((f) => f === d || f.startsWith(d + '/'))).join(', ') || 'none' });
  return { title: 'map', rows };
}

export function standup(c: ToolCtx, hours = 24): Report {
  const since = `${hours} hours ago`;
  const email = git(c.root, ['config', '--get', 'user.email']).trim();
  const commits = git(c.root, ['log', `--since=${since}`, ...(email ? [`--author=${email}`] : []), '--pretty=format:%h %s']).split('\n').filter(Boolean).map((l) => clean(l, 110));
  const rows: Row[] = [{ level: commits.length ? 'info' : 'skip', label: `${commits.length} commit(s) in the last ${hours}h`, detail: commits.length ? '' : 'none' }];
  for (const cm of commits.slice(0, 10)) rows.push({ level: 'info', label: `  ${cm}` });
  const store = storeFor(c.root, c.o);
  if (store.exists()) {
    const q = store.load();
    const cutoff = (c.now ?? Date.now()) - hours * 3600_000;
    const done = Object.values(q.items).filter((i) => i.doneAt && i.doneAt >= cutoff);
    rows.push({ level: done.length ? 'pass' : 'info', label: `done: ${done.length}`, detail: done.map((i) => `${i.id} ${i.title}`).join(' | ').slice(0, 300) });
    const prog = Object.values(q.items).filter((i) => i.status === 'in-progress');
    rows.push({ level: 'info', label: `in progress: ${prog.length}`, detail: prog.map((i) => `${i.id} ${i.title}`).join(' | ').slice(0, 300) });
    const blocked = Object.values(q.items).filter((i) => i.status === 'blocked');
    rows.push({ level: blocked.length ? 'warn' : 'info', label: `blocked: ${blocked.length}`, detail: blocked.map((i) => `${i.id} ${i.blockedReason ?? ''}`).join(' | ').slice(0, 300) });
    const decisions = store.journal(200).filter((j) => j.at >= cutoff && j.kind === 'handoff' && j.text);
    for (const d of decisions.slice(-3)) rows.push({ level: 'info', label: 'handoff', detail: clean(d.text ?? '', 160) });
  }
  void lastChecks;
  return { title: `standup (last ${hours}h)`, rows };
}
