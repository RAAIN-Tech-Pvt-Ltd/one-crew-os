// Automated QA for issues. Each issue that can be checked by a machine has a check file, test/issues/<n>.json, that
// ties every acceptance criterion written on the issue to a check: a named test, a scripted command, a file's content,
// or, where only a person can judge, a reason why. `node scripts/test/issue-qa.mjs` runs them all and prints the
// result. With --apply it posts the proof on each issue and closes the issue when every criterion passed by machine;
// an issue with a criterion left to a person is never closed. Guide: .docs/issue-qa.md.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueCriteria, normalize } from '../../src/core/qa/issue.ts';

export { issueCriteria, normalize };
export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const CHECKS = join(ROOT, 'test', 'issues');
export const MARK = '<!-- issue-qa';
const DEFAULT_REPO = 'RAAIN-Tech-Pvt-Ltd/onecrew-os';
const RUN_TIMEOUT = 120_000;
const TEST_TIMEOUT = 300_000;

/** Reads and validates a check file; throws with the file's name and what is wrong. */
export function readCheckFile(file) {
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  const where = `${file}:`;
  if (!Number.isInteger(spec.issue) || spec.issue < 1) throw new Error(`${where} "issue" must be the issue number`);
  if (!Array.isArray(spec.criteria) || !spec.criteria.length) throw new Error(`${where} "criteria" must list every acceptance criterion`);
  for (const [i, c] of spec.criteria.entries()) {
    const at = `${where} criterion ${i + 1}`;
    if (typeof c.criterion !== 'string' || !c.criterion.trim()) throw new Error(`${at} needs its text in "criterion"`);
    const kinds = ['test', 'run', 'file', 'person'].filter((k) => c[k] !== undefined);
    if (kinds.length !== 1) throw new Error(`${at} needs exactly one of test, run, file or person`);
    if (c.test !== undefined && (typeof c.test !== 'string' || !Array.isArray(c.names) || !c.names.length)) throw new Error(`${at}: a test check names the file in "test" and the tests in "names"`);
    if (c.run !== undefined && (!Array.isArray(c.run) || !c.run.length || typeof c.expect !== 'string')) throw new Error(`${at}: a run check gives the command as a list in "run" and what it must print in "expect"`);
    if (c.in !== undefined && c.in !== 'repo') throw new Error(`${at}: "in" is "repo" or left out`);
    if (c.file !== undefined && (typeof c.file !== 'string' || !Array.isArray(c.has) || !c.has.length)) throw new Error(`${at}: a file check names the file in "file" and the text it must hold in "has"`);
    if (c.person !== undefined && (typeof c.person !== 'string' || !c.person.trim())) throw new Error(`${at}: a person check says why only a person can judge it`);
  }
  return spec;
}

/** Every check file, or only the named issues'. */
export function checkFiles(dir = CHECKS, only = []) {
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)).map((f) => join(dir, f));
  const want = new Set(only.map(String));
  return want.size ? all.filter((f) => want.has(f.match(/(\d+)\.json$/)[1])) : all.sort((a, b) => Number(a.match(/(\d+)\.json$/)[1]) - Number(b.match(/(\d+)\.json$/)[1]));
}

/** The results of one test run in TAP form: each test's name and whether it passed, skipped or failed. */
export function parseTap(output) {
  const results = [];
  for (const line of String(output).split(/\r?\n/)) {
    const m = /^\s*(not )?ok \d+ - (.*?)(?:\s+#\s+(SKIP|TODO)\b.*)?$/.exec(line);
    if (!m) continue;
    results.push({ name: m[2], state: m[1] ? 'fail' : m[3] ? 'skip' : 'pass' });
  }
  return results;
}

/** Whether the named tests ran and passed: each name must match at least one test, and none of those may fail or skip. */
export function judgeTests(results, names) {
  const problems = [];
  for (const name of names) {
    const hits = results.filter((r) => r.name.includes(name));
    if (!hits.length) problems.push(`no test named "${name}" ran`);
    else if (hits.some((r) => r.state === 'fail')) problems.push(`"${name}" failed`);
    else if (hits.some((r) => r.state === 'skip')) problems.push(`"${name}" was skipped`);
  }
  return problems;
}

function runProcess(command, args, { cwd, env, timeout }) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const keep = (chunk) => { output = `${output}${chunk}`.slice(-400_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', (error) => { clearTimeout(timer); done({ code: -1, output: `${output}${error.message}` }); });
    child.on('close', (code, signal) => { clearTimeout(timer); done({ code: signal ? -1 : code, output, signal }); });
  });
}

/** The caller's environment without the marker that makes a nested `node --test` report to a parent test run. */
function ownEnv() {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  return env;
}

/** A sandbox for scripted runs: a fresh working folder and a fresh home, so a check never touches real data. */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'issue-qa-'));
  // A git identity in the empty home, so commits work; a repository's own setting still wins, unlike GIT_AUTHOR_*.
  writeFileSync(join(dir, '.gitconfig'), '[user]\n\tname = Issue QA\n\temail = issue-qa@example.invalid\n');
  const env = { ...ownEnv(), HOME: dir, USERPROFILE: dir, ONECREW_HOME: join(dir, '.onecrew-home'), NO_COLOR: '1' };
  return { dir, env, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Runs each test file once, however many criteria name it, at most `parallel` at a time, and keeps the parsed results.
 * Tests run as `npm test` runs them: from the repository, with the caller's environment.
 */
export function testRunner({ root = ROOT, run = runProcess, parallel = 4 } = {}) {
  const runs = new Map();
  let active = 0;
  const waiting = [];
  const slot = () => (active < parallel ? (active++, Promise.resolve()) : new Promise((go) => waiting.push(go)));
  const free = () => { const next = waiting.shift(); if (next) next(); else active--; };
  return (file) => {
    if (!runs.has(file)) {
      runs.set(file, slot()
        .then(() => run(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', '--test-reporter=tap', join(root, file)], { cwd: root, env: ownEnv(), timeout: TEST_TIMEOUT }))
        .then((r) => ({ results: parseTap(r.output), crashed: r.code === -1 }))
        .finally(free));
    }
    return runs.get(file);
  };
}

/**
 * Checks one criterion. Returns { status: 'pass' | 'fail' | 'person', proof }. A scripted run that several criteria
 * share runs once when they pass the same `runs` map.
 */
export async function checkCriterion(c, { root = ROOT, tests = testRunner({ root }), run = runProcess, runs = new Map() } = {}) {
  if (c.person !== undefined) return { status: 'person', proof: c.person };
  if (c.test !== undefined) {
    if (!existsSync(join(root, c.test))) return { status: 'fail', proof: `${c.test} does not exist` };
    const { results, crashed } = await tests(c.test);
    const problems = judgeTests(results, c.names);
    if (crashed) problems.push('the test run timed out');
    const label = `${c.test}: ${c.names.map((n) => `"${n}"`).join(', ')}`;
    return problems.length ? { status: 'fail', proof: `${label}: ${problems.join('; ')}` } : { status: 'pass', proof: `${label} passed` };
  }
  if (c.file !== undefined) {
    const path = join(root, c.file);
    if (!existsSync(path)) return { status: 'fail', proof: `${c.file} does not exist` };
    const text = readFileSync(path, 'utf8');
    const missing = c.has.filter((h) => !text.includes(h));
    const present = (c.lacks ?? []).filter((h) => text.includes(h));
    const problems = [...missing.map((m) => `lacks "${m}"`), ...present.map((p) => `still has "${p}"`)];
    return problems.length ? { status: 'fail', proof: `${c.file} ${problems.join('; ')}` } : { status: 'pass', proof: `${c.file} has ${c.has.map((h) => `"${h}"`).join(', ')}` };
  }
  const key = JSON.stringify([c.run, c.timeout ?? RUN_TIMEOUT, c.in ?? 'sandbox']);
  if (!runs.has(key)) {
    const box = sandbox();
    const args = c.run.map((a) => a.replaceAll('{root}', root).replaceAll('{sandbox}', box.dir));
    const command = args[0] === 'node' ? process.execPath : args[0];
    runs.set(key, run(command, args.slice(1), { cwd: c.in === 'repo' ? root : box.dir, env: box.env, timeout: c.timeout ?? RUN_TIMEOUT }).finally(box.done));
  }
  const result = await runs.get(key);
  const shown = c.run.join(' ');
  const exit = c.exit ?? 0;
  if (result.code !== exit) return { status: 'fail', proof: `\`${shown}\` exited ${result.code}, expected ${exit}: ${tail(result.output)}` };
  if (!new RegExp(c.expect, 'm').test(result.output)) return { status: 'fail', proof: `\`${shown}\` did not print /${c.expect}/: ${tail(result.output)}` };
  return { status: 'pass', proof: `\`${shown}\` exited ${exit} and printed /${c.expect}/` };
}

function tail(text) {
  return normalize(String(text).slice(-300)) || '(no output)';
}

/** An issue that lists no criteria is checked against its own sentences: the check file quotes them, word for word. */
function quoted(issue, spec) {
  const body = normalize(issue.body ?? '');
  const gone = spec.criteria.map((c) => normalize(c.criterion)).filter((c) => !body.includes(c));
  return gone.length ? `the issue lists no criteria, and does not say: ${gone.map((g) => `"${g}"`).join('; ')}` : '';
}

/**
 * The outcome for one issue. stale: the check file no longer lists the issue's criteria as written. failed: a check
 * failed. person: every machine check passed and at least one criterion is left to a person. passed: everything
 * passed by machine, so the issue can close.
 */
export function outcome(issue, spec, checked) {
  const written = issueCriteria(issue.body);
  if (!written || !written.length) {
    const reason = quoted(issue, spec);
    return reason ? { kind: 'stale', reason } : judged(checked);
  }
  const filed = spec.criteria.map((c) => normalize(c.criterion));
  const missing = written.filter((w) => !filed.includes(w));
  const extra = filed.filter((f) => !written.includes(f));
  if (missing.length || extra.length) {
    const parts = [];
    if (missing.length) parts.push(`not in the check file: ${missing.map((m) => `"${m}"`).join('; ')}`);
    if (extra.length) parts.push(`no longer on the issue: ${extra.map((e) => `"${e}"`).join('; ')}`);
    return { kind: 'stale', reason: parts.join('. ') };
  }
  return judged(checked);
}

function judged(checked) {
  if (checked.some((r) => r.status === 'fail')) return { kind: 'failed' };
  if (checked.some((r) => r.status === 'person')) return { kind: 'person' };
  return { kind: 'passed' };
}

const HEADLINE = {
  passed: 'Automated QA passed: every acceptance criterion was checked by machine and passed. Closing as completed.',
  person: 'Automated QA passed every criterion a machine can check. The rest is left to a person, so this stays open.',
  failed: 'Automated QA failed: at least one acceptance criterion did not pass. This stays open.',
  stale: 'Automated QA could not run: the check file does not match the acceptance criteria on this issue. This stays open.',
};
const SIGN = { pass: 'passed', fail: 'failed', person: 'left to a person' };

/** The proof posted on the issue. The first line carries the commit and outcome, so a rerun on the same commit posts nothing new. */
export function proofComment({ number, sha, node, date, result, spec, checked }) {
  const lines = [`${MARK} sha=${sha} outcome=${result.kind} -->`, HEADLINE[result.kind], ''];
  lines.push(`Checked on \`${sha.slice(0, 7)}\` with Node ${node} on ${date}.`, '');
  if (result.kind === 'stale') {
    lines.push(`${result.reason[0].toUpperCase()}${result.reason.slice(1)}.`, '');
  } else {
    lines.push('| Acceptance criterion | Result | Evidence |', '| --- | --- | --- |');
    spec.criteria.forEach((c, i) => lines.push(`| ${cell(c.criterion)} | ${SIGN[checked[i].status]} | ${cell(checked[i].proof)} |`));
    lines.push('');
  }
  lines.push(`Run it again: \`node scripts/test/issue-qa.mjs --issue ${number}\`.`);
  return lines.join('\n');
}

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

/** The issue's newest proof comment's commit and outcome, so the same proof is not posted twice. */
export function lastProof(comments) {
  for (const comment of [...comments].reverse()) {
    const m = /<!-- issue-qa sha=(\w+) outcome=(\w+) -->/.exec(comment.body ?? '');
    if (m) return { sha: m[1], kind: m[2] };
  }
  return null;
}

/** GitHub through the gh CLI's REST calls. */
export function gitHub(repo = DEFAULT_REPO) {
  const api = (path, args = []) => JSON.parse(execFileSync('gh', ['api', ...args, path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) || 'null');
  return {
    issue: (n) => api(`repos/${repo}/issues/${n}`),
    comments: (n) => {
      const all = [];
      for (let page = 1; ; page++) {
        const batch = api(`repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`);
        all.push(...batch);
        if (batch.length < 100) return all;
      }
    },
    comment: (n, body) => api(`repos/${repo}/issues/${n}/comments`, ['-X', 'POST', '-f', `body=${body}`]),
    close: (n) => api(`repos/${repo}/issues/${n}`, ['-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=completed']),
  };
}

function git(...args) {
  return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
}

/**
 * Checks every issue named, or every check file. With apply, posts the proof once per commit and closes a passed issue.
 * Returns the outcomes; the caller exits 1 when any failed or is stale.
 */
export async function qa({ issues = [], apply = false, github, sha, root = ROOT, dir = CHECKS, log = console.log, node = process.version, date = new Date().toISOString().slice(0, 10), tests } = {}) {
  const runTests = tests ?? testRunner({ root });
  const runs = new Map();
  const report = [];
  for (const file of checkFiles(dir, issues)) {
    const spec = readCheckFile(file);
    const issue = github.issue(spec.issue);
    if (issue.state !== 'open') {
      log(`#${spec.issue} is already closed; skipped`);
      report.push({ number: spec.issue, kind: 'closed' });
      continue;
    }
    const checked = await Promise.all(spec.criteria.map((c) => checkCriterion(c, { root, tests: runTests, runs })));
    const result = outcome(issue, spec, checked);
    log(`#${spec.issue} ${result.kind}${result.reason ? `: ${result.reason}` : ''}`);
    checked.forEach((r, i) => { if (r.status !== 'pass') log(`  ${SIGN[r.status]}: ${normalize(spec.criteria[i].criterion)} (${r.proof})`); });
    report.push({ number: spec.issue, kind: result.kind });
    if (!apply) continue;
    const before = lastProof(github.comments(spec.issue));
    if (before && before.sha === sha && before.kind === result.kind) {
      log(`  proof for ${sha.slice(0, 7)} already posted`);
    } else {
      github.comment(spec.issue, proofComment({ number: spec.issue, sha, node, date, result, spec, checked }));
      log('  proof posted');
    }
    if (result.kind === 'passed') {
      github.close(spec.issue);
      log('  closed');
    }
  }
  return report;
}

/** A starting check file for an issue: its criteria as written, each left to a person until a check replaces it. */
export function draft(issue) {
  const written = issueCriteria(issue.body) ?? [];
  return JSON.stringify({ issue: issue.number, title: issue.title, criteria: written.map((criterion) => ({ criterion, person: 'not yet automated' })) }, null, 2);
}

async function main(argv) {
  const args = argv.slice(2);
  const apply = args.includes('--apply');
  const repo = value(args, '--repo') ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  const issues = args.flatMap((a, i) => (args[i - 1] === '--issue' ? a.split(',') : []));
  const github = gitHub(repo);
  const drafted = value(args, '--draft');
  if (drafted) {
    console.log(draft(github.issue(drafted)));
    return 0;
  }
  const sha = git('rev-parse', 'HEAD');
  if (apply) {
    if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('--apply needs a clean checkout: the proof names a commit, so it must be the code that ran');
    try { execFileSync('git', ['-C', ROOT, 'merge-base', '--is-ancestor', sha, 'origin/dev']); }
    catch { throw new Error('--apply needs a commit that is on origin/dev, so an issue closes only for merged code'); }
  }
  const report = await qa({ issues, apply, github, sha });
  const counts = Object.groupBy(report, (r) => r.kind);
  console.log(Object.entries(counts).map(([k, v]) => `${v.length} ${k}`).join(', ') || 'no check files');
  return report.some((r) => r.kind === 'failed' || r.kind === 'stale') ? 1 : 0;
}

function value(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv).then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 2; });
}
