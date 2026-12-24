/**
 * Policy packs: curated rule sets checked deterministically against the tracked files of a repository. The packs are
 * plain JSON in `policy-packs/`, free and open like the rest of the standards kit. A repository chooses its packs and
 * records reviewed exceptions in `.onecrew/policy/config.json`, which is committed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from '../state.ts';

export interface Rule {
  id: string;
  severity: 'error' | 'warn' | 'info';
  type: 'exists' | 'absent' | 'forbid' | 'require' | 'exists-if';
  files: string;
  pattern?: string;
  if?: string;
  why: string;
  fix: string;
}

export interface Pack {
  id: string;
  title: string;
  summary: string;
  rules: Rule[];
}

export interface PolicyConfig {
  packs: string[];
  waivers: Record<string, string>;
}

export interface Violation {
  pack: string;
  rule: string;
  severity: Rule['severity'];
  file?: string;
  line?: number;
  detail: string;
}

export interface CheckResult {
  violations: Violation[];
  waived: Violation[];
  ran: number;
}

const MAX_BYTES = 1024 * 1024;
const PACKS_DIR = fileURLToPath(new URL('./policy-packs/', import.meta.url));

export function loadPacks(dir = PACKS_DIR): Pack[] {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Pack);
}

export const configFile = (root: string): string => join(root, '.onecrew', 'policy', 'config.json');

/** A missing file means no packs and no waivers; a file that cannot be read is an error, never an empty policy. */
export function readConfig(root: string): PolicyConfig {
  const file = configFile(root);
  if (!existsSync(file)) return { packs: [], waivers: {} };
  let raw: Partial<PolicyConfig>;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<PolicyConfig>;
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${(e as Error).message}); fix or delete it`);
  }
  return { packs: Array.isArray(raw.packs) ? raw.packs : [], waivers: raw.waivers && typeof raw.waivers === 'object' ? raw.waivers : {} };
}

export const writeConfig = (root: string, cfg: PolicyConfig): void => writeJsonAtomic(configFile(root), cfg);

/** `**` any depth, `*` within a segment, `?` one character; alternatives with `|`. */
export function globRe(glob: string): RegExp {
  const one = (g: string): string => {
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const c = g[i]!;
      if (c === '*' && g[i + 1] === '*') {
        re += g[i + 2] === '/' ? '(?:.*/)?' : '.*';
        i += g[i + 2] === '/' ? 2 : 1;
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return re;
  };
  return new RegExp(`^(?:${glob.split('|').map(one).join('|')})$`);
}

function trackedFiles(root: string): string[] {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ls-files failed in ${root}: ${(r.stderr || '').trim().slice(0, 200) || 'not a git repository'}`);
  return r.stdout.split('\0').filter(Boolean);
}

export function check(root: string, packs: Pack[], cfg: PolicyConfig): CheckResult {
  const files = trackedFiles(root);
  const cache = new Map<string, string | null>();
  const text = (f: string): string | null => {
    if (cache.has(f)) return cache.get(f)!;
    let t: string | null = null;
    try {
      if (statSync(join(root, f)).size <= MAX_BYTES) {
        const b = readFileSync(join(root, f));
        t = b.includes(0) ? null : b.toString('utf8');
      }
    } catch {
      t = null; // a tracked file that was deleted from the working tree has nothing to scan
    }
    cache.set(f, t);
    return t;
  };
  const violations: Violation[] = [];
  let ran = 0;
  for (const pack of packs) {
    for (const r of pack.rules) {
      ran++;
      const matching = files.filter((f) => globRe(r.files).test(f));
      const v = (detail: string, file?: string, line?: number): void => { violations.push({ pack: pack.id, rule: r.id, severity: r.severity, detail, ...(file ? { file } : {}), ...(line ? { line } : {}) }); };
      if (r.type === 'exists' && !matching.length) v(`none of ${r.files} exists`);
      else if (r.type === 'exists-if' && files.some((f) => globRe(r.if ?? '').test(f)) && !matching.length) v(`${r.if} is present but none of ${r.files} is`);
      else if (r.type === 'absent') for (const f of matching) v('must not be in git', f);
      else if (r.type === 'require') {
        const p = new RegExp(r.pattern ?? '', 'm');
        if (!matching.some((f) => p.test(text(f) ?? ''))) v(`${r.files} does not contain the required setting`);
      } else if (r.type === 'forbid') {
        const p = new RegExp(r.pattern ?? '', 'gm');
        for (const f of matching) {
          const t = text(f);
          if (!t) continue;
          const m = p.exec(t);
          p.lastIndex = 0;
          if (m) v(`matches ${r.id}`, f, t.slice(0, m.index).split('\n').length);
        }
      }
    }
  }
  const isWaived = (x: Violation): boolean => Boolean(cfg.waivers[`${x.pack}/${x.rule}`] ?? cfg.waivers[x.rule]);
  return { violations: violations.filter((x) => !isWaived(x)), waived: violations.filter(isWaived), ran };
}
