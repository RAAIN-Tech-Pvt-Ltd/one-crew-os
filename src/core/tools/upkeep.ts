/**
 * Upkeep reports: what is out of date (`deps`), what could be cleaned up (`clean`), and the repository's state on one
 * page (`health`). All three only read and report; nothing is changed or deleted.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../standards/checks.ts';
import { lastChecks, storeFor } from '../work/brief.ts';
import { isQuiet } from '../work/store.ts';
import { history, readSchedule } from '../schedule/run.ts';
import type { Report, Row } from './report.ts';
import { summarize, tryRun } from './report.ts';
import { governance } from './toolbox.ts';
import type { ToolCtx } from './toolbox.ts';

const tracked = (root: string) => git(root, ['ls-files']).split(/\r?\n/).filter(Boolean);
const folderOf = (f: string) => f.split('/').slice(0, -1).join('/');

interface Outdated { current?: string; wanted?: string; latest?: string }

const major = (v: string | undefined) => Number(/^\D*(\d+)/.exec(v ?? '')?.[1] ?? NaN);

/** Outdated dependencies, by ecosystem. A tool that is not installed is a skipped row, never a pass. */
export async function deps(c: ToolCtx): Promise<Report> {
  const files = tracked(c.root);
  const rows: Row[] = [];
  const npmDirs = [...new Set(files.filter((f) => /(^|\/)package\.json$/.test(f) && !f.includes('node_modules/')).map(folderOf))]
    .filter((d) => existsSync(join(c.root, d, 'node_modules'))).slice(0, 8);
  for (const dir of npmDirs) {
    const label = `npm${dir ? ` (${dir})` : ''}`;
    const r = await tryRun('npm', ['outdated', '--json'], join(c.root, dir), 120_000);
    if (!r.found) { rows.push({ level: 'skip', label, detail: 'npm is not installed' }); continue; }
    let list: Record<string, Outdated> = {};
    try { list = JSON.parse(r.out.slice(r.out.indexOf('{')) || '{}') as Record<string, Outdated>; } catch { rows.push({ level: 'skip', label, detail: 'npm outdated gave no readable answer' }); continue; }
    const names = Object.keys(list);
    const behind = names.filter((n) => major(list[n]?.latest) > major(list[n]?.current));
    if (!names.length) rows.push({ level: 'pass', label, detail: 'every dependency is on its latest version' });
    else {
      rows.push({
        level: behind.length ? 'warn' : 'info', label,
        detail: `${names.length} outdated, ${behind.length} a major version behind${behind.length ? `: ${behind.slice(0, 6).map((n) => `${n} ${list[n]?.current} -> ${list[n]?.latest}`).join(', ')}` : ''}`,
        fix: behind.length ? 'read each changelog before a major upgrade; npm update applies the rest within their ranges' : undefined,
      });
    }
  }
  const pkgWithoutModules = files.filter((f) => /(^|\/)package\.json$/.test(f)).map(folderOf).filter((d) => !npmDirs.includes(d) && !existsSync(join(c.root, d, 'node_modules')));
  if (pkgWithoutModules.length) rows.push({ level: 'skip', label: `npm (${pkgWithoutModules.slice(0, 3).join(', ') || '.'})`, detail: 'not installed here (no node_modules), so npm cannot compare', fix: 'npm ci, then run deps again' });
  if (files.some((f) => /(^|\/)Cargo\.toml$/.test(f))) {
    const r = await tryRun('cargo', ['outdated', '--root-deps-only', '--exit-code', '1'], c.root, 180_000);
    rows.push(!r.found || /no such (sub)?command/i.test(r.out) ? { level: 'skip', label: 'cargo', detail: 'cargo-outdated is not installed', fix: 'cargo install cargo-outdated' }
      : r.code === 0 ? { level: 'pass', label: 'cargo' } : { level: 'info', label: 'cargo', detail: r.out.trim().split('\n').slice(-3).join(' | ') });
  }
  if (files.some((f) => /(^|\/)go\.mod$/.test(f))) {
    const r = await tryRun('go', ['list', '-u', '-m', '-f', '{{if .Update}}{{.Path}} {{.Version}} -> {{.Update.Version}}{{end}}', 'all'], c.root, 180_000);
    const lines = r.out.trim().split('\n').filter((l) => l.includes('->'));
    rows.push(!r.found ? { level: 'skip', label: 'go', detail: 'go is not installed' } : { level: lines.length ? 'info' : 'pass', label: 'go', detail: lines.length ? `${lines.length} module(s) have updates: ${lines.slice(0, 4).join(', ')}` : 'no module updates' });
  }
  if (files.some((f) => /(^|\/)(requirements[^/]*\.txt|pyproject\.toml)$/.test(f))) {
    rows.push({ level: 'skip', label: 'python', detail: 'outdated packages depend on the environment you install into; run pip list --outdated in it' });
  }
  const bot = files.some((f) => /^\.github\/dependabot\.ya?ml$|(^|\/)renovate\.json5?$|^\.github\/renovate\.json5?$/.test(f));
  rows.push(bot ? { level: 'pass', label: 'automatic update pull requests are configured' } : { level: 'info', label: 'no Dependabot or Renovate configuration', fix: 'add .github/dependabot.yml so updates arrive as pull requests' });
  if (!rows.some((r) => r.label.startsWith('npm') || ['cargo', 'go', 'python'].includes(r.label))) rows.unshift({ level: 'info', label: 'no dependency manifest found' });
  return { title: 'deps', rows, notes: ['Read only: nothing was installed or upgraded.'] };
}

function sizeOf(path: string, budget = { files: 20_000 }): number {
  let total = 0;
  const walk = (p: string) => {
    if (budget.files-- <= 0) return;
    let s;
    try { s = statSync(p); } catch { return; }
    if (s.isDirectory()) { let names: string[] = []; try { names = readdirSync(p); } catch { return; } for (const n of names) walk(join(p, n)); }
    else total += s.size;
  };
  walk(path);
  return total;
}

const mb = (n: number) => (n >= 1_000_000_000 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);

/** What could be cleaned up, and the command for each. Nothing is deleted. */
export function clean(c: ToolCtx): Report {
  const rows: Row[] = [];
  // Ignored files git would remove, without removing them (-n), counted by top-level entry.
  const ignored = git(c.root, ['clean', '-ndX']).split(/\r?\n/).map((l) => l.replace(/^Would remove /, '').trim()).filter(Boolean);
  const heavy = ignored.filter((p) => !/(^|\/)node_modules\/?$|(^|\/)\.env/.test(p))
    .map((p) => ({ p, size: sizeOf(join(c.root, p)) })).sort((a, b) => b.size - a.size).slice(0, 6);
  const total = heavy.reduce((n, x) => n + x.size, 0);
  rows.push(heavy.length
    ? { level: total > 500_000_000 ? 'warn' : 'info', label: `ignored build output and caches: ${mb(total)}`, detail: heavy.map((x) => `${x.p} ${mb(x.size)}`).join(', '), fix: 'git clean -dX -n to review, then without -n to remove (it never touches tracked files)' }
    : { level: 'pass', label: 'no ignored build output or caches' });
  const modules = ignored.filter((p) => /(^|\/)node_modules\/?$/.test(p));
  if (modules.length) rows.push({ level: 'info', label: `${modules.length} node_modules folder(s)`, detail: 'kept: removing them only means reinstalling' });
  const base = c.o?.baseBranch ?? 'main';
  const current = git(c.root, ['branch', '--show-current']).trim();
  const merged = git(c.root, ['branch', '--merged', base, '--format=%(refname:short)']).split(/\r?\n/).map((s) => s.trim()).filter((b) => b && b !== base && b !== current);
  rows.push(merged.length ? { level: 'info', label: `${merged.length} local branch(es) already merged into ${base}`, detail: merged.slice(0, 8).join(', '), fix: `onecrew git branch delete <name> (it deletes merged branches only)` } : { level: 'pass', label: `no local branches left merged into ${base}` });
  const prunable = git(c.root, ['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/).filter((b) => /\nprunable/.test(b)).map((b) => /^worktree (.*)$/m.exec(b)?.[1] ?? '');
  rows.push(prunable.length ? { level: 'info', label: `${prunable.length} worktree(s) whose folder is gone`, detail: prunable.join(', '), fix: 'git worktree prune' } : { level: 'pass', label: 'no stale worktrees' });
  const stashes = git(c.root, ['stash', 'list']).split(/\r?\n/).filter(Boolean);
  if (stashes.length) rows.push({ level: 'info', label: `${stashes.length} stash(es)`, detail: stashes.slice(0, 3).join(' | '), fix: 'onecrew git stash to review; drop the ones you no longer need' });
  return { title: 'clean', rows, notes: ['Report only: nothing was deleted.'] };
}

/** The repository on one page: checks, governance, work, the schedule and git. */
export function health(c: ToolCtx): Report {
  const rows: Row[] = [];
  const checks = lastChecks(c.root);
  rows.push({ level: checks.startsWith('passed') ? 'pass' : checks.startsWith('FAILED') ? 'fail' : 'skip', label: 'last checks', detail: checks, fix: 'onecrew standards check' });
  if (c.o) {
    const g = summarize(governance(c));
    rows.push({ level: g.fail ? 'fail' : g.warn ? 'warn' : 'pass', label: 'governance', detail: `${g.pass} passed, ${g.warn} warning(s), ${g.fail} failed`, fix: 'onecrew governance' });
  } else rows.push({ level: 'skip', label: 'governance', detail: 'the standards kit is not installed here', fix: 'onecrew standards install' });
  const store = storeFor(c.root, c.o);
  if (store.exists()) {
    const q = store.load();
    const open = Object.values(q.items).filter((i) => i.status !== 'done' && i.status !== 'dropped');
    const blocked = open.filter((i) => i.status === 'blocked');
    const quiet = open.filter((i) => isQuiet(i, c.now ?? Date.now()));
    const found = open.filter((i) => i.labels.includes('schedule'));
    rows.push({ level: quiet.length || found.length ? 'warn' : 'info', label: `${open.length} open work item(s)`, detail: `${blocked.length} blocked, ${quiet.length} quiet claim(s), ${found.length} filed by scheduled jobs`, fix: 'onecrew next' });
  } else rows.push({ level: 'skip', label: 'work map', detail: 'none here', fix: 'onecrew work add "<first item>"' });
  try {
    const jobs = readSchedule(c.root).jobs;
    const runs = history(c.root, 200);
    const last = new Map(runs.map((r) => [r.job, r]));
    const bad = jobs.filter((j) => last.get(j.id) && last.get(j.id)?.outcome !== 'passed');
    rows.push(jobs.length
      ? { level: bad.length ? 'warn' : 'pass', label: `${jobs.length} scheduled job(s)`, detail: jobs.map((j) => `${j.id} ${last.get(j.id)?.outcome ?? 'not run yet'}`).join(', '), fix: 'onecrew schedule history' }
      : { level: 'info', label: 'no scheduled jobs', fix: 'onecrew schedule add nightly-audit --check audit --at "daily 02:00"' });
  } catch (e) {
    rows.push({ level: 'fail', label: 'schedule', detail: (e as Error).message.split('\n')[0], fix: 'fix .onecrew/schedule.json' });
  }
  const branch = git(c.root, ['branch', '--show-current']).trim() || '(detached)';
  const changed = git(c.root, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean).length;
  const counts = git(c.root, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']).trim().split(/\s+/);
  const [behind, ahead] = counts.length === 2 ? counts.map(Number) : [NaN, NaN];
  rows.push({ level: changed || (behind ?? 0) > 0 ? 'info' : 'pass', label: `git: ${branch}`, detail: `${changed} uncommitted, ${Number.isNaN(ahead) ? 'no upstream' : `${ahead} ahead, ${behind} behind`}` });
  return { title: 'health', rows };
}
