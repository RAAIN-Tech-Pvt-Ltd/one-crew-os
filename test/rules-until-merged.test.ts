// `--until-branch-merged` for personal rules (issue 221): a rule ends once its branch reaches the main line or is
// deleted, as git on this computer sees it, and a branch with no work of its own is not yet merged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { branchEndOf, gitBranchCheck } from '../src/core/agentpane/branch-end.ts';
import { addRule, rules, rulesFor, sessionRules, settleBranches } from '../src/core/agentpane/rules.ts';
import { ruleViews, rulesCommand } from '../src/core/agentpane/rules-cli.ts';

const base = mkdtempSync(join(tmpdir(), 'onecrew-rules-merged-'));
after(() => rmSync(base, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-18T12:00:00Z');
const MIN = 60_000;

function repo(name: string): { dir: string; git: (...a: string[]) => string; commit: (f: string) => void } {
  const dir = join(base, name);
  const git = (...a: string[]): string => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '-b', 'dev', dir]);
  git('config', 'user.email', 't@example.com'); git('config', 'user.name', 't'); git('config', 'commit.gpgsign', 'false');
  const commit = (f: string): void => { writeFileSync(join(dir, f), f); git('add', f); git('commit', '-q', '-m', f); };
  commit('a');
  return { dir, git, commit };
}

test('a branch is open until its own work reaches the main line, merged after, and deleted once it is gone', () => {
  const r = repo('states');
  assert.throws(() => branchEndOf(r.dir), /dev is the branch others merge into/);
  assert.throws(() => branchEndOf(r.dir, 'nope'), /there is no branch nope/);
  r.git('checkout', '-q', '-b', 'feature/x');
  const end = branchEndOf(r.dir);
  assert.equal(end.branch, 'feature/x');
  assert.equal(end.into, 'dev');
  assert.equal(gitBranchCheck(end), 'open', 'a branch with no commits of its own is not merged');
  r.commit('b');
  assert.equal(gitBranchCheck(end), 'open');
  r.git('checkout', '-q', 'dev');
  r.git('merge', '-q', '--no-ff', '-m', 'merge', 'feature/x');
  assert.equal(gitBranchCheck(end), 'merged');
  r.git('branch', '-q', '-D', 'feature/x');
  assert.equal(gitBranchCheck(end), 'deleted');
  assert.equal(gitBranchCheck({ ...end, repo: join(base, 'gone') }), 'open', 'what git cannot answer never ends a rule');
  assert.throws(() => branchEndOf(join(base, 'gone')), /needs a git repository/);
});

test('rules add --until-branch-merged ends the rule once the branch is merged, and sessions are told why it was withdrawn', () => {
  const r = repo('cli');
  const home = join(base, 'home-cli');
  r.git('checkout', '-q', '-b', 'feature/pay');
  const out: string[] = [];
  const say = (t: string): void => { out.push(t); };
  assert.equal(rulesCommand(['add', 'do not touch payments', '--until-branch-merged'], r.dir, home, say, NOW), 0);
  assert.match(out.pop()!, /^R-1 added for everywhere  until feature\/pay is merged into dev\./);
  assert.equal(rulesCommand(['add', 'both ends', '--until', '2026-12-20', '--until-branch-merged'], r.dir, home, say, NOW), 1);
  assert.match(out.pop()!, /not both/);

  const who = { session: '', repo: r.dir, agent: 'claude', account: 'claude' };
  const told = sessionRules(home, who, undefined, NOW + MIN);
  assert.match(told.text, /do not touch payments/);

  r.commit('pay');
  r.git('checkout', '-q', 'dev');
  r.git('merge', '-q', '--no-ff', '-m', 'merge', 'feature/pay');
  assert.deepEqual(rulesFor(home, who, NOW + 2 * MIN).map((a) => a.rule.id), [], 'a merged branch ends the rule');
  const [rule] = rules(home);
  assert.equal(rule!.endedBy, 'merged');
  assert.equal(rule!.expires, NOW + 2 * MIN);
  assert.match(sessionRules(home, who, told.told, NOW + 3 * MIN).text, /R-1 do not touch payments \(ended: feature\/pay was merged\)/);

  rulesCommand(['list'], r.dir, home, say, NOW + 4 * MIN);
  assert.match(out.pop()!, /^R-1\s+expired\s+do not touch payments\n.*ended 2026-12-18 12:02 UTC: feature\/pay was merged$/);
  const [view] = ruleViews(home, NOW + 5 * MIN);
  assert.equal(view!.state, 'expired');
  assert.equal(view!.switch, null);
});

test('rules until gives a rule a branch to wait for, or takes its end away; the check runs at most twice a minute', () => {
  const r = repo('until');
  const home = join(base, 'home-until');
  r.git('checkout', '-q', '-b', 'feature/y');
  r.commit('y');
  r.git('checkout', '-q', 'dev');
  const out: string[] = [];
  const say = (t: string): void => { out.push(t); };
  addRule(home, { text: 'freeze', expires: NOW + 86_400_000 }, NOW);
  assert.equal(rulesCommand(['until', 'R-1', 'branch-merged', 'feature/y'], r.dir, home, say, NOW), 0);
  assert.equal(out.pop(), 'R-1  until feature/y is merged into dev.');
  assert.equal(rules(home)[0]!.expires, undefined, 'a branch end replaces the day');

  let asked = 0;
  const check = (): 'merged' => { asked++; return 'merged'; };
  assert.equal(settleBranches(home, NOW, check).length, 1);
  assert.equal(settleBranches(home, NOW + MIN, check).length, 0, 'a rule ends once');
  assert.equal(asked, 1);

  assert.equal(rulesCommand(['until', 'R-1', 'none'], r.dir, home, say, NOW), 0);
  assert.equal(out.pop(), 'R-1 has no end.');
  const [after_] = rules(home);
  assert.equal(after_!.untilMerged, undefined);
  assert.equal(after_!.endedBy, undefined);
  assert.equal(after_!.expires, undefined);
});
