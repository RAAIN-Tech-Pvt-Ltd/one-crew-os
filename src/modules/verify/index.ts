/**
 * Verified delivery: deterministic gates, a test-integrity guard, a tamper-evident evidence ledger, an optional
 * independent review by another agent, and an approval bound to the exact change.
 *
 *   onecrew verify run [--base ref] [--gate name] [--allow "<reason>"]   integrity guard + gates, recorded in the ledger
 *   onecrew verify status [--base ref]                                    is this exact change verified and approved?
 *   onecrew verify approve [--by name] [--note text] [--base ref]         approve the current change (needs passing evidence)
 *   onecrew verify check [--base ref]                                     exit 0 only when the current change is approved
 *   onecrew verify review [--account id] [--base ref]                     ask another agent (onecrew dispatch) to review the diff
 *   onecrew verify ledger [--verify]                                      the evidence, and whether the chain is intact
 *   onecrew verify gates [add <name> "<command>" | remove <name>]         the gates (default: the repository's check)
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { readJson } from '../../core/state.ts';
import { type Ctx, args, command, onecrewArgv, git, out, repoRoot, sh, sha256, stateDir, table, UsageError, writeJson } from '../_shared/kit.ts';
import { type Finding, type GateResult, type LedgerEntry, appendEntry, changeBase, changeFingerprint, readLedger, verifyChain } from '../../core/evidence/ledger.ts';
import { spawnSync } from 'node:child_process';

interface Gate {
  name: string;
  run: string;
}

interface VerifyConfig {
  gates: Gate[];
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$|Tests?\.(cs|java|kt)$|_spec\.rb$/;
const SKIP = [
  { re: /\b(it|test|describe|context)\.(skip|only|todo)\s*\(|\b(xit|xdescribe|xtest|fit|fdescribe)\s*\(/, rule: 'focused-or-skipped' },
  { re: /@pytest\.mark\.(skip|xfail)|unittest\.skip|pytest\.skip\(/, rule: 'focused-or-skipped' },
  { re: /@(Disabled|Ignore)\b|\[(Ignore|Skip)\b|t\.Skip\(|#\[ignore\]/, rule: 'focused-or-skipped' },
  { re: /\{\s*skip\s*:\s*true|\btest\s*\([^)]*,\s*\{\s*skip\b/, rule: 'focused-or-skipped' },
];
const ASSERT = /\b(assert\w*|expect|should|require\.\w+|t\.(Error|Fatal|Fail)\w*|Assert\.\w+)\s*[(.]/g;

function config(root: string): VerifyConfig {
  const c = readJson<VerifyConfig>(join(stateDir(root, 'verify'), 'config.json'), { gates: [] });
  if (c.gates.length) return c;
  return { gates: defaultGates(root) };
}

function defaultGates(root: string): Gate[] {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    if (pkg.scripts?.check) return [{ name: 'check', run: 'npm run check' }];
    if (pkg.scripts?.test) return [{ name: 'test', run: 'npm test' }];
  } catch {
    /* not node */
  }
  if (existsSync(join(root, 'go.mod'))) return [{ name: 'test', run: 'go test ./...' }];
  if (existsSync(join(root, 'Cargo.toml'))) return [{ name: 'test', run: 'cargo test' }];
  if (existsSync(join(root, 'pyproject.toml'))) return [{ name: 'test', run: 'python -m pytest' }];
  return [];
}

/** The test-integrity guard: deleted tests, newly skipped or focused tests, and assertions removed from tests. */
function integrity(root: string, base: string): Finding[] {
  const findings: Finding[] = [];
  if (!base) return findings;
  const status = git(root, ['diff', '--name-status', '-z', '--no-renames', base, '--'], { allowFail: true }).split('\0').filter(Boolean);
  for (let i = 0; i + 1 < status.length; i += 2) {
    const [st, file] = [status[i]!, status[i + 1]!];
    if (st === 'D' && TEST_FILE.test(file)) findings.push({ severity: 'block', file, rule: 'test-deleted', detail: 'a test file was deleted' });
  }
  const diff = git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, '--'], { allowFail: true });
  let file = '';
  const tally = new Map<string, { added: number; removed: number }>();
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '');
      continue;
    }
    if (!TEST_FILE.test(file) || line.startsWith('---')) continue;
    const t = tally.get(file) ?? { added: 0, removed: 0 };
    if (line.startsWith('+')) {
      for (const s of SKIP) if (s.re.test(line)) findings.push({ severity: 'block', file, rule: s.rule, detail: `adds ${line.slice(1).trim().slice(0, 80)}` });
      t.added += (line.match(ASSERT) ?? []).length;
    } else if (line.startsWith('-')) t.removed += (line.match(ASSERT) ?? []).length;
    tally.set(file, t);
  }
  for (const [f, t] of tally) if (t.removed > t.added) findings.push({ severity: 'warn', file: f, rule: 'assertions-removed', detail: `${t.removed - t.added} fewer assertions` });
  return findings;
}

function who(p: { str(n: string): string | undefined }): string {
  return p.str('by') ?? process.env.ONECREW_AGENT ?? (process.env.CLAUDECODE ? 'claude-code' : userInfo().username);
}

interface State {
  base: string;
  head: string;
  change: string;
  files: string[];
  gates?: LedgerEntry;
  approval?: LedgerEntry;
  review?: LedgerEntry;
  verdict: 'approved' | 'verified' | 'failing' | 'unverified';
}

function currentState(root: string, baseRef?: string): State {
  const base = changeBase(root, baseRef);
  const fp = changeFingerprint(root, base);
  const mine = readLedger(root).filter((e) => e.change === fp.change && e.base === base);
  const gates = mine.filter((e) => e.kind === 'gates').at(-1);
  const approval = mine.filter((e) => e.kind === 'approval').at(-1);
  const review = mine.filter((e) => e.kind === 'review').at(-1);
  const verdict = approval && gates?.ok ? 'approved' : gates?.ok ? 'verified' : gates ? 'failing' : 'unverified';
  return { base, head: fp.head, change: fp.change, files: fp.files, ...(gates ? { gates } : {}), ...(approval ? { approval } : {}), ...(review ? { review } : {}), verdict };
}

export function activate(ctx: Ctx): void {
  command(ctx, 'run', 'run the integrity guard and the gates on this change and record the evidence', (argv) => {
    const p = args(argv, [], ['base', 'gate', 'allow', 'by']);
    const root = repoRoot();
    const base = changeBase(root, p.str('base'));
    const fp = changeFingerprint(root, base);
    const findings = integrity(root, base);
    const blocking = findings.filter((f) => f.severity === 'block');
    const override = p.str('allow');
    const only = p.list('gate');
    const gates = config(root).gates.filter((g) => !only.length || only.includes(g.name));
    if (!gates.length) throw new Error('no gates: add one with onecrew verify gates add <name> "<command>"');
    const results: GateResult[] = [];
    if (!blocking.length || override) {
      for (const g of gates) {
        out(`gate ${g.name}: ${g.run}`);
        const r = sh(root, g.run);
        results.push({ name: g.name, run: g.run, code: r.code, ms: r.ms, outputHash: sha256(r.output), tail: r.output.trimEnd().split('\n').slice(-8).join('\n').slice(-1500) });
        out(`  ${r.code === 0 ? 'pass' : `FAIL (exit ${r.code})`} in ${(r.ms / 1000).toFixed(1)}s`);
      }
    }
    const after = changeFingerprint(root, base);
    if (after.change !== fp.change) throw new Error('the change was modified while the gates ran; nothing was recorded. Run again.');
    const ok = results.length === gates.length && results.every((r) => r.code === 0) && (!blocking.length || !!override);
    const e = appendEntry(root, { kind: 'gates', base, head: fp.head, change: fp.change, by: who(p), ok, gates: results, findings, ...(override && blocking.length ? { override } : {}) });
    for (const f of findings) out(`${f.severity === 'block' ? 'BLOCK' : 'warn '} ${f.rule} ${f.file}: ${f.detail}`);
    if (blocking.length && !override) out('The integrity guard blocked this change; gates did not run. Fix it, or record a reason with --allow "<reason>".');
    out(`${ok ? 'Verified' : 'Not verified'}: evidence #${e.seq} for change ${fp.change.slice(0, 12)} (${fp.files.length} files from ${base.slice(0, 10) || 'nothing'}).`);
    return ok ? 0 : 1;
  });

  command(ctx, 'status', 'whether this exact change is verified and approved', (argv) => {
    const p = args(argv, [], ['base']);
    const s = currentState(repoRoot(), p.str('base'));
    if (p.has('json')) {
      out(JSON.stringify(s, null, 2));
      return 0;
    }
    out(`Change ${s.change.slice(0, 12)} (${s.files.length} files from ${s.base.slice(0, 10) || 'nothing'}): ${s.verdict}`);
    if (s.gates) out(`  gates #${s.gates.seq} ${s.gates.ok ? 'passed' : 'failed'} ${s.gates.at}${s.gates.override ? ` (override: ${s.gates.override})` : ''}`);
    if (s.review) out(`  review #${s.review.seq} ${s.review.ok ? 'approve' : 'changes requested'} by ${s.review.by}`);
    if (s.approval) out(`  approved #${s.approval.seq} by ${s.approval.by} ${s.approval.at}`);
    if (s.verdict === 'unverified') out('  run onecrew verify run');
    return 0;
  });

  command(ctx, 'approve', 'approve the current change; the approval is bound to its exact diff', (argv) => {
    const p = args(argv, [], ['base', 'by', 'note']);
    const root = repoRoot();
    const s = currentState(root, p.str('base'));
    if (!s.gates?.ok) throw new Error(`this exact change has no passing evidence (${s.verdict}); run onecrew verify run first`);
    const note = p.str('note');
    const e = appendEntry(root, { kind: 'approval', base: s.base, head: s.head, change: s.change, by: who(p), ok: true, ...(note ? { note } : {}) });
    out(`Approved change ${s.change.slice(0, 12)} as evidence #${e.seq}. Any further edit needs a new run and approval.`);
    return 0;
  });

  command(ctx, 'check', 'exit 0 only when the current change is verified and approved (for hooks and CI)', (argv) => {
    const p = args(argv, ['allow-unapproved'], ['base']);
    const root = repoRoot();
    const chain = verifyChain(readLedger(root));
    if (!chain.ok) {
      out(`The evidence ledger is broken at line ${chain.line}: ${chain.reason}.`);
      return 1;
    }
    const s = currentState(root, p.str('base'));
    const ok = s.verdict === 'approved' || (p.has('allow-unapproved') && s.verdict === 'verified');
    out(ok ? `ok: change ${s.change.slice(0, 12)} is ${s.verdict}` : `not ready: change ${s.change.slice(0, 12)} is ${s.verdict}`);
    return ok ? 0 : 1;
  });

  command(ctx, 'review', 'ask another agent to review the diff (through onecrew dispatch) and record its verdict', (argv) => {
    const p = args(argv, [], ['base', 'account', 'model']);
    const root = repoRoot();
    const s = currentState(root, p.str('base'));
    const diff = git(root, ['diff', '--no-color', '--stat', s.base, '--'], { allowFail: true }) + '\n' + git(root, ['diff', '--no-color', '-U3', s.base, '--'], { allowFail: true }).slice(0, 120_000);
    const prompt = `You are an independent reviewer. Do not edit any file. Review this change for correctness, security and missing tests.\nEnd your answer with exactly one line: VERDICT: APPROVE or VERDICT: CHANGES.\n\n${diff}`;
    const c = onecrewArgv();
    const promptFile = join(mkdtempSync(join(tmpdir(), 'onecrew-review-')), 'prompt.md');
    writeFileSync(promptFile, prompt);
    const r = spawnSync(c.cmd, [...c.pre, 'dispatch', '--prompt-file', promptFile, '--kind', 'review', '--cwd', root, ...(p.str('account') ? ['--account', p.str('account')!] : []), ...(p.str('model') ? ['--model', p.str('model')!] : [])], { cwd: root, encoding: 'utf8', timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    const text = `${r.stdout ?? ''}`;
    const verdict = /VERDICT:\s*(APPROVE|CHANGES)/i.exec(text)?.[1]?.toUpperCase();
    if (r.status !== 0 || !verdict) throw new Error(`the review did not finish with a verdict (exit ${r.status}): ${(r.stderr || text).trim().slice(-300)}`);
    const e = appendEntry(root, { kind: 'review', base: s.base, head: s.head, change: s.change, by: `agent:${p.str('account') ?? 'auto'}`, ok: verdict === 'APPROVE', note: sha256(text) });
    out(text.trimEnd());
    out(`Review recorded as evidence #${e.seq}: ${verdict === 'APPROVE' ? 'approve' : 'changes requested'}.`);
    return verdict === 'APPROVE' ? 0 : 1;
  });

  command(ctx, 'ledger', 'the evidence for this repository and whether its hash chain is intact', (argv) => {
    const p = args(argv, ['verify'], []);
    const root = repoRoot();
    const all = readLedger(root);
    const chain = verifyChain(all);
    if (p.has('json')) {
      out(JSON.stringify({ chain, entries: all }, null, 2));
      return chain.ok ? 0 : 1;
    }
    if (!p.has('verify')) {
      const rows = [['#', 'when', 'kind', 'ok', 'change', 'by']];
      for (const e of all.slice(-30)) rows.push([String(e.seq), e.at.slice(0, 16), e.kind, e.ok ? 'yes' : 'no', e.change.slice(0, 12), e.by]);
      out(all.length ? table(rows) : 'No evidence yet. Run onecrew verify run.');
    }
    out(chain.ok ? `Chain intact (${all.length} entries).` : `Chain BROKEN at line ${chain.line}: ${chain.reason}.`);
    return chain.ok ? 0 : 1;
  });

  command(ctx, 'gates', 'list, add or remove the gates (default: the repository check command)', (argv) => {
    const p = args(argv, [], []);
    const root = repoRoot();
    const file = join(stateDir(root, 'verify'), 'config.json');
    const own = readJson<VerifyConfig>(file, { gates: [] });
    const [sub, name, ...cmd] = p.pos;
    if (sub === 'add') {
      if (!name || !/^[a-z][a-z0-9-]{0,30}$/.test(name) || !cmd.length) throw new UsageError('gates add <name> "<command>"');
      own.gates = [...own.gates.filter((g) => g.name !== name), { name, run: cmd.join(' ') }];
      writeJson(file, own);
    } else if (sub === 'remove') {
      own.gates = own.gates.filter((g) => g.name !== name);
      writeJson(file, own);
    } else if (sub) throw new UsageError('gates [add <name> "<command>" | remove <name>]');
    const gates = config(root).gates;
    out(gates.length ? table([['gate', 'command'], ...gates.map((g) => [g.name, g.run])]) : 'No gates. Add one with onecrew verify gates add <name> "<command>".');
    if (!own.gates.length && gates.length) out('(detected from the repository; add your own to replace them)');
    return 0;
  });

  ctx.addRpc('status', () => currentState(repoRoot()));
}
