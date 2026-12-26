/**
 * A release from plan to production and back: version, cutoff, candidate, tests, go or no-go, tag, deploy, smoke
 * test, rollback and hotfix. Each stage is recorded in the repository with the commit it applied to, so nothing is
 * shipped that was not the thing tested and approved. The deploy, smoke and rollback commands are yours; onecrew runs
 * them in order and records what happened. The delivery metrics are computed from those records.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../agentops/failures.ts';
import { findSecrets } from '../standards/checks.ts';
import { loadOptions } from '../standards/options.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { storeFor } from '../work/brief.ts';
import { calendarVersion, type Scheme } from './versioning.ts';

export class ReleaseError extends Error {}

export interface Environment {
  name: string;
  deploy?: string;
  smoke?: string;
  rollback?: string;
  /** The QA cases that must pass there after a deploy, such as `tag:smoke`. */
  tests?: string;
  /** Where its commands run: this computer, or GitHub Actions through onecrew's workflow. */
  runs?: 'here' | 'github';
  /** The names of the secrets GitHub holds for it, never the values. */
  secrets?: string[];
  /** A person's go is needed before deploying here [true for production]. */
  approval?: boolean;
}

export interface ReleaseConfig {
  base: string;
  /** Cut a release/<version> branch (true), or release from the base branch (false, trunk). */
  branch: boolean;
  tagPrefix: string;
  /** How releases are numbered [semver]. */
  scheme: Scheme;
  versionFiles: string[];
  check: string;
  /** The QA cases that must pass on this computer before a candidate counts as tested, such as `all`. */
  tests?: string;
  environments: Environment[];
  /** What onecrew does by itself after a step, each off until a person turns it on. */
  automate: { board?: boolean; github?: boolean };
}

export interface Event {
  at: string;
  what: 'planned' | 'cut' | 'candidate' | 'tested' | 'test-failed' | 'approved' | 'published' | 'deployed' | 'deploy-failed' | 'smoked' | 'smoke-failed' | 'rolled-back' | 'no-go' | 'finished' | 'abandoned';
  commit?: string;
  env?: string;
  by?: string;
  note?: string;
  /** What was known when a person decided. */
  reasons?: { what: string; ok: boolean; detail: string }[];
}

export interface Release {
  version: string;
  kind: 'release' | 'hotfix';
  /** The released tag this one follows. */
  from: string | null;
  branch: string | null;
  events: Event[];
}

export function config(root: string): ReleaseConfig {
  const own = readRecord<{ release?: Partial<ReleaseConfig> }>(join(root, '.onecrew', 'standards.json'), {}).release ?? {};
  const o = loadOptions(root);
  return {
    base: own.base ?? o?.baseBranch ?? 'main',
    branch: own.branch ?? false,
    tagPrefix: own.tagPrefix ?? 'v',
    scheme: own.scheme ?? 'semver',
    versionFiles: own.versionFiles ?? ['package.json', 'pyproject.toml', 'VERSION'].filter((f) => existsSync(join(root, f))),
    check: own.check ?? (o ? `${o.onecrewCommand} standards check --tier full` : ''),
    ...(own.tests ? { tests: own.tests } : {}),
    environments: own.environments ?? [{ name: 'production' }],
    automate: own.automate ?? {},
  };
}

export const needsApproval = (env: Environment): boolean => env.approval ?? /^prod(uction)?$/i.test(env.name);

export function git(root: string, ...args: string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    throw new ReleaseError(`git ${args[0]}: ${String((e as { stderr?: unknown }).stderr ?? (e as Error).message).trim().split('\n')[0]}`);
  }
}
const tryGit = (root: string, ...args: string[]): string => {
  try { return git(root, ...args); } catch { return ''; }
};
export const head = (root: string): string => git(root, 'rev-parse', 'HEAD');
/** Uncommitted changes, leaving out the release records themselves. */
export const dirty = (root: string): string[] => git(root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l && !/\/releases\/[^/]+\.(json|md)"?$/.test(l));

// ---- versions ------------------------------------------------------------------------------------------------------

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function lastTag(root: string, prefix: string): string | null {
  const all = tryGit(root, 'tag', '--list', `${prefix}*`).split('\n').filter((t) => SEMVER.test(t.slice(prefix.length)));
  const key = (t: string): number[] => t.slice(prefix.length).split('.').map(Number);
  return all.sort((a, b) => { const x = key(a); const y = key(b); return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!; }).pop() ?? null;
}

export function bump(version: string, part: 'major' | 'minor' | 'patch'): string {
  const m = SEMVER.exec(version);
  if (!m) throw new ReleaseError(`'${version}' is not a version like 1.2.3`);
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return part === 'major' ? `${a + 1}.0.0` : part === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

export interface Suggestion {
  part: 'major' | 'minor' | 'patch';
  version: string;
  why: string;
  commits: string[];
  since: string | null;
}

/** The next version from Conventional Commits since the last tag: a breaking change, a feature, else a patch. */
export function suggest(root: string): Suggestion {
  const { tagPrefix, versionFiles, scheme } = config(root);
  const since = lastTag(root, tagPrefix);
  const log = tryGit(root, 'log', '--pretty=format:%s%x00%b%x01', since ? `${since}..HEAD` : 'HEAD');
  const entries = log.split('\x01').map((e) => e.trim()).filter(Boolean).map((e) => { const [subject = '', body = ''] = e.split('\0'); return { subject, body }; });
  const breaking = entries.filter((e) => /^\w+(\([^)]*\))?!:/.test(e.subject) || /^BREAKING[ -]CHANGE:/m.test(e.body)).length;
  const features = entries.filter((e) => /^feat(\([^)]*\))?:/.test(e.subject)).length;
  const part = breaking ? 'major' : features ? 'minor' : 'patch';
  const fromFile = versionFiles.map((f) => readVersion(root, f)).find(Boolean);
  const current = since ? since.slice(tagPrefix.length) : (fromFile ?? '0.0.0');
  if (scheme === 'calver') return { part, version: calendarVersion(since ? current : null, new Date()), why: 'releases are numbered by date', commits: entries.map((e) => e.subject), since };
  const version = since ? bump(current, current.startsWith('0.') && part === 'major' ? 'minor' : part) : current === '0.0.0' ? '0.1.0' : current;
  const why = !since ? 'there is no release tag yet' : breaking ? `${breaking} breaking change(s)${current.startsWith('0.') ? ' before 1.0, so the minor number moves' : ''}` : features ? `${features} feature(s)` : `${entries.length} change(s), none marked as a feature or breaking`;
  return { part, version, why, commits: entries.map((e) => e.subject), since };
}

const VERSION_LINE: [RegExp, RegExp][] = [
  [/package\.json$/, /("version"\s*:\s*")([^"]+)(")/],
  [/pyproject\.toml$/, /^(version\s*=\s*")([^"]+)(")/m],
  [/(^|\/)VERSION$/, /^()(\S+)()/],
];

function readVersion(root: string, file: string): string | undefined {
  const rule = VERSION_LINE.find(([name]) => name.test(file));
  if (!rule || !existsSync(join(root, file))) return undefined;
  return rule[1].exec(readFileSync(join(root, file), 'utf8'))?.[2];
}

export function writeVersion(root: string, file: string, version: string): boolean {
  const rule = VERSION_LINE.find(([name]) => name.test(file));
  if (!rule || !existsSync(join(root, file))) return false;
  const text = readFileSync(join(root, file), 'utf8');
  const next = text.replace(rule[1], (_m, a: string, _old: string, c: string) => `${a}${version}${c}`);
  if (next !== text) writeFileSync(join(root, file), next);
  return next !== text;
}

export function changelog(root: string, release: Release, date: string): void {
  const { tagPrefix } = config(root);
  const range = release.from ? `${release.from}..HEAD` : 'HEAD';
  const commits = tryGit(root, 'log', '--no-merges', '--pretty=format:%s', range).split('\n').filter((c) => c && !c.startsWith('chore(release)'));
  const group = (re: RegExp) => commits.filter((c) => re.test(c)).map((c) => `- ${c.replace(/^\w+(\([^)]*\))?!?:\s*/, '').slice(0, 160)}`);
  const parts = [['Breaking', /^\w+(\([^)]*\))?!:/], ['Added', /^feat(\([^)]*\))?:/], ['Fixed', /^fix(\([^)]*\))?:/], ['Other', /^(?!(feat|fix)(\([^)]*\))?!?:)/]] as const;
  const body = parts.map(([title, re]) => { const list = group(re); return list.length ? `### ${title}\n\n${list.join('\n')}\n` : ''; }).filter(Boolean).join('\n');
  const file = join(root, 'CHANGELOG.md');
  const old = existsSync(file) ? readFileSync(file, 'utf8') : '# Changelog\n';
  const heading = `## ${tagPrefix}${release.version} - ${date}`;
  if (old.includes(`## ${tagPrefix}${release.version} `)) return;
  const at = old.indexOf('\n## ');
  const section = `${heading}\n\n${body || '- No recorded changes\n'}`;
  writeFileSync(file, at < 0 ? `${old.trimEnd()}\n\n${section}` : `${old.slice(0, at)}\n${section}${old.slice(at)}`);
}

// ---- records -------------------------------------------------------------------------------------------------------

const dir = (root: string): string => join(storeFor(root, loadOptions(root)).dir, 'releases');
export const recordDir = dir;

/** What the changelog says about this version, or its commits when it has no section. */
export function notesOf(root: string, r: Release): string {
  const file = join(root, 'CHANGELOG.md'), text = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '', at = text.indexOf(`## ${config(root).tagPrefix}${r.version} `);
  if (at >= 0) { const body = text.slice(text.indexOf('\n', at) + 1), end = body.indexOf('\n## '); return (end < 0 ? body : body.slice(0, end)).trim(); }
  const to = standing(r).candidate ?? 'HEAD';
  return tryGit(root, 'log', '--no-merges', '--pretty=format:- %s', r.from ? `${r.from}..${to}` : to);
}

export function releases(root: string): Release[] {
  if (!existsSync(dir(root))) return [];
  return readdirSync(dir(root)).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(dir(root), n), 'utf8')) as Release)
    .sort((a, b) => (a.events[0]?.at ?? '').localeCompare(b.events[0]?.at ?? ''));
}

export function save(root: string, release: Release): void {
  mkdirSync(dir(root), { recursive: true });
  writeJsonAtomic(join(dir(root), `${release.version}.json`), release);
}

export const closed = (r: Release): boolean => r.events.some((e) => e.what === 'finished' || e.what === 'abandoned');

export function openRelease(root: string, version?: string): Release {
  const all = releases(root);
  if (version) {
    const found = all.find((r) => r.version === version);
    if (!found) throw new ReleaseError(`no release ${version}. List them: onecrew release status`);
    return found;
  }
  const open = all.filter((r) => !closed(r));
  if (!open.length) throw new ReleaseError('no release is open. Start one: onecrew release plan');
  return open[open.length - 1]!;
}

export function record(root: string, release: Release, event: Omit<Event, 'at'>, now = new Date()): void {
  if (event.note && findSecrets(event.note).length) throw new ReleaseError('the note looks like it holds a secret; it is not recorded');
  release.events.push({ at: now.toISOString(), ...event, ...(event.note ? { note: event.note.slice(0, 1000) } : {}) });
  save(root, release);
}

const last = (r: Release, ...what: Event['what'][]): Event | undefined => [...r.events].reverse().find((e) => what.includes(e.what));

/** What happened last on an environment with this candidate; what an earlier candidate did there says nothing about this one. */
export function live(r: Release, env: string): Event | undefined {
  const from = r.events.map((e) => e.what).lastIndexOf('candidate');
  return r.events.slice(from + 1).reverse().find((e) => e.env === env && ['deployed', 'deploy-failed', 'smoked', 'smoke-failed', 'rolled-back'].includes(e.what));
}
/** A person said no to this candidate, and no newer one was made. */
export const refused = (r: Release): Event | undefined => { const e = last(r, 'candidate', 'no-go'); return e?.what === 'no-go' ? e : undefined; };
/** The last lines a command said, with anything like a credential taken out. */
export const shown = (output: string): string => redact(output).split('\n').slice(-40).join('\n').slice(-6000).replace(/```/g, "'''").trim();

/** The candidate commit, and whether the tests and the approval were of that commit. */
export function standing(r: Release): { candidate?: string; tested: boolean; approved: boolean; published: boolean } {
  const candidate = last(r, 'candidate')?.commit;
  const test = last(r, 'tested', 'test-failed');
  const ok = !!candidate && test?.what === 'tested' && test.commit === candidate;
  return { candidate, tested: ok, approved: ok && last(r, 'approved')?.commit === candidate, published: !!last(r, 'published') };
}

/** What to do now, as one command, and why. */
export function nextStep(root: string, r: Release): { command: string; why: string } {
  const c = config(root);
  const s = standing(r);
  if (closed(r)) return { command: 'onecrew release plan', why: 'this release is closed' };
  if (c.branch && !r.events.some((e) => e.what === 'cut')) return { command: 'onecrew release cut', why: 'freeze what goes into this version' };
  if (refused(r)) return { command: 'onecrew release candidate', why: `no-go: ${refused(r)!.note ?? 'fix what was found'}. Fix it, commit, then make a new candidate` };
  if (!s.candidate) return { command: 'onecrew release candidate', why: 'set the version, write the changelog and mark the commit to test' };
  if (!s.tested) return { command: 'onecrew release test', why: last(r, 'test-failed') ? 'the last test run failed: fix, then make a new candidate if code changed' : 'the candidate has not been tested' };
  const before = c.environments.filter((e) => !needsApproval(e));
  for (const env of before) {
    const state = live(r, env.name)?.what;
    if (!state || state === 'rolled-back' || state === 'deploy-failed') return { command: `onecrew release deploy ${env.name}`, why: 'try it before production' };
    if (state !== 'smoked') return { command: `onecrew release smoke ${env.name}`, why: state === 'smoke-failed' ? 'the smoke test failed: fix or roll back' : 'check it works there' };
  }
  if (!s.approved) return { command: 'onecrew release approve "<why it is ready>"', why: 'your go or no-go' };
  if (!s.published) return { command: 'onecrew release publish --push', why: 'tag exactly what was tested and approved' };
  for (const env of c.environments.filter(needsApproval)) {
    const state = live(r, env.name)?.what;
    if (!state || state === 'deploy-failed') return { command: `onecrew release deploy ${env.name}`, why: 'ship it' };
    if (state === 'smoke-failed') return { command: `onecrew release rollback ${env.name} "<what failed>"`, why: 'production is failing its smoke test' };
    if (state === 'rolled-back') return { command: 'onecrew release hotfix', why: 'fix what made you roll back' };
    if (state !== 'smoked') return { command: `onecrew release smoke ${env.name}`, why: 'check production works' };
  }
  return { command: 'onecrew release finish', why: 'everything is deployed and checked' };
}

/** What the next step asks of a person, for a screen that takes the answer in a form: the step's name, where it goes, and whether it needs words. */
export function stepAsks(root: string, r: Release): { name: string; target?: string; words: 'required' | 'optional' | 'none'; mayFail: boolean; runs?: string } {
  const c = config(root);
  const [name = '', second] = nextStep(root, r).command.split(' ').slice(2);
  const target = ['deploy', 'smoke', 'rollback'].includes(name) ? c.environments.find((e) => e.name === second) : undefined;
  const cases = (tests: string | undefined, on?: string): string => (tests ? `onecrew qa run ${tests}${on ? ` --on ${on}` : ''}` : '');
  const both = (...x: (string | undefined)[]): string | undefined => x.filter(Boolean).join(' and ') || undefined;
  const runs = name === 'test' ? both(c.check, cases(c.tests)) : name === 'deploy' ? target?.deploy : name === 'smoke' ? both(target?.smoke, cases(target?.tests, target?.name)) : name === 'rollback' ? target?.rollback : undefined;
  const words = name === 'approve' || name === 'rollback' || ((name === 'test' || name === 'smoke') && !runs) ? 'required' : name === 'test' || name === 'smoke' ? 'optional' : 'none';
  return { name, ...(target ? { target: target.name } : {}), words, mayFail: name === 'smoke' && !runs, ...(runs ? { runs } : {}) };
}

/** Released commits that the base branch does not have yet: a hotfix or release branch that must be merged back. */
export function notMergedBack(root: string, r: Release): boolean {
  const { base } = config(root);
  const commit = last(r, 'published')?.commit;
  if (!r.branch || !commit) return false;
  try {
    execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', commit, base], { windowsHide: true, stdio: 'ignore' });
    return false;
  } catch {
    return true;
  }
}

// ---- delivery metrics -----------------------------------------------------------------------------------------

export interface Metric {
  name: string;
  value: string;
  basis: string;
}

const median = (xs: number[]): number | undefined => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : undefined);
const span = (ms: number | undefined): string => (ms === undefined ? 'missing' : ms >= 172_800_000 ? `${(ms / 86_400_000).toFixed(1)} days` : ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} hours` : `${Math.max(1, Math.round(ms / 60_000))} min`);

/**
 * DORA's five delivery measures (dora.dev/guides/dora-metrics), computed from the production deployments recorded
 * here. A rollback or failed smoke test marks a deployment failed; a hotfix is an unplanned deployment.
 */
export function metrics(root: string, now: number, days = 90): { days: number; deployments: number; metrics: Metric[] } {
  const c = config(root);
  const production = (c.environments.find(needsApproval) ?? c.environments[c.environments.length - 1])?.name ?? 'production';
  const since = now - days * 86_400_000;
  const all = releases(root);
  const deploys: { at: number; release: Release; failedAt?: number }[] = [];
  for (const r of all) {
    for (const [i, e] of r.events.entries()) {
      if (e.what !== 'deployed' || e.env !== production || Date.parse(e.at) < since) continue;
      const bad = r.events.slice(i + 1).find((x) => x.env === production && (x.what === 'smoke-failed' || x.what === 'rolled-back'));
      const fixed = all.some((h) => h.kind === 'hotfix' && h.from === `${c.tagPrefix}${r.version}`);
      deploys.push({ at: Date.parse(e.at), release: r, ...(bad ? { failedAt: Date.parse(bad.at) } : fixed ? { failedAt: Date.parse(e.at) } : {}) });
    }
  }
  deploys.sort((a, b) => a.at - b.at);
  const leads: number[] = [];
  for (const d of deploys) {
    const commit = d.release.events.find((e) => e.what === 'published')?.commit;
    if (!commit) continue;
    const range = d.release.from ? `${d.release.from}..${commit}` : commit;
    for (const t of tryGit(root, 'log', '--no-merges', '--pretty=format:%ct', range).split('\n').filter(Boolean)) leads.push(d.at - Number(t) * 1000);
  }
  const failed = deploys.filter((d) => d.failedAt !== undefined);
  const recoveries = failed.flatMap((d) => { const next = deploys.find((x) => x.at > d.failedAt! && x.failedAt === undefined); return next ? [next.at - d.failedAt!] : []; });
  const share = (n: number): string => (deploys.length ? `${Math.round((n / deploys.length) * 100)}%` : 'missing');
  return {
    days,
    deployments: deploys.length,
    metrics: [
      { name: 'deployment frequency', value: deploys.length ? `${(deploys.length / (days / 7)).toFixed(2)} a week` : 'missing', basis: `${deploys.length} ${production} deployment(s) in ${days} days` },
      { name: 'change lead time', value: span(median(leads.filter((x) => x >= 0))), basis: `median over ${leads.length} commit(s), commit to ${production}` },
      { name: 'change fail rate', value: share(failed.length), basis: `${failed.length} followed by a failed smoke test, rollback or hotfix` },
      { name: 'failed deployment recovery time', value: span(median(recoveries)), basis: recoveries.length ? `median of ${recoveries.length}` : 'no recovery recorded' },
      { name: 'deployment rework rate', value: share(deploys.filter((d) => d.release.kind === 'hotfix').length), basis: 'hotfix deployments, which were not planned' },
    ],
  };
}
