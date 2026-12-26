/**
 * The standards kit: the governance a serious project accumulates (rules for agents and people, enforcement hooks,
 * one check command that editors, git and CI all run, a docs system, change records), generated for any repository
 * instead of written by hand. Everything is a plain file in the repository; once written it belongs to the user.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../state.ts';
import { LOCK_FILE, OPTIONS_FILE } from './files.ts';
import { allowChecks, checksAllowed } from '../trust.ts';

export type PackId = 'core' | 'continuity' | 'docs' | 'changes' | 'skills' | 'agent-hooks' | 'git-hooks' | 'ci' | 'boundary';

export interface PackInfo {
  id: PackId;
  title: string;
  /** What the user gets, in plain words (shown in setup). */
  gives: string;
  /** What it touches outside its own new files. */
  touches?: string;
}

export const PACKS: PackInfo[] = [
  { id: 'core', title: 'Working rules', gives: 'Rules every agent and person follows: engineering contract (what is fixed, what you can override), communication, secrets and safety, git workflow, writing style.' },
  { id: 'continuity', title: 'Shared to-do list', gives: 'A work map (.todo/): the next issues in order with dependencies, who holds what, a handoff each session leaves, and a brief a new session loads by itself, so no session starts blind.', touches: 'a SessionStart hook in .claude/settings.json' },
  { id: 'docs', title: 'Documents folder', gives: 'A .docs/ folder: index, documentation contract, governance rules table, decision log, ADRs with an index, a feature-doc template.' },
  { id: 'changes', title: 'Notes on each change', gives: 'A .changes/ folder: one short record per task (problem, options, what changed, what was and was not verified), reused as the PR description and release notes.' },
  { id: 'skills', title: 'AI assistant shortcuts', gives: 'Reusable Claude Code skills (change gates, change recording, testing, docs, review, production readiness), slash commands (/check, /review) and agent roles.' },
  { id: 'agent-hooks', title: 'AI assistant safety checks', gives: 'Claude Code hooks that block an edit to a protected file, check each edit, refuse a failing commit or push, and check the work before a turn ends.', touches: '.claude/settings.json (merged, never replaced)' },
  { id: 'git-hooks', title: 'Checks before each commit', gives: 'Pre-commit, commit-message and pre-push hooks that run the same checks for people.', touches: 'git config core.hooksPath for this repository' },
  { id: 'ci', title: 'Checks on GitHub', gives: 'A GitHub Actions workflow that runs the same checks on every pull request.' },
  { id: 'boundary', title: 'Business files kept apart', gives: 'A rule and a check keeping pricing, market analysis and roadmaps out of the code repository (they belong in your business repository).' },
];

export type Preset = 'minimal' | 'standard' | 'strict' | 'custom';

export interface ProtectedPath {
  glob: string;
  why: string;
  instead: string;
}

export interface DocRule {
  /** Code that, when changed, owes a documentation update. */
  code: string[];
  /** Any of these changing satisfies the rule. */
  docs: string[];
}

export interface StandardsOptions {
  version: 1;
  /** The response style agents use here by convention. A person's own choice for the same folder wins. */
  style?: string;
  project: string;
  preset: Preset;
  packs: PackId[];
  /** Agents may not write attribution (Co-Authored-By, "Generated with") into commits, PRs or files. */
  forbidAgentSignatures: boolean;
  /** An agent proposes a change and waits for approval before editing. The developer can override per session. */
  approvalGate: boolean;
  /** An agent commits and pushes only when asked. */
  commitOnlyWhenAsked: boolean;
  /** A change to mapped code must also change a mapped doc, or say why not in a `Docs-Impact:` trailer. */
  docsImpact: boolean;
  protectedPaths: ProtectedPath[];
  docsImpactRules: DocRule[];
  /** Your own commands, run by `onecrew standards check`: format, lint, types, tests. */
  steps: { fast: Step[]; full: Step[]; pr: Step[] };
  /** Words that mark business content that does not belong in the code repository. */
  boundaryTerms: string[];
  /** Documents whose links are resolved by something else (a site generator, a copy step), as globs. */
  linkCheckSkip: string[];
  /** Tell coding agents what onecrew added: a rule for Claude Code and a marked block in AGENTS.md and GEMINI.md. */
  agentPointers: boolean;
  /** Add only the session-start hook beside hooks of your own, so a new session is told the state of the work. */
  sessionHook: boolean;
  /** Your slow steps (lint, types, tests, build): wait for them, or run them in the background and keep working. */
  slowChecks: 'wait' | 'background';
  /** The base branch pull-request checks compare against. */
  baseBranch: string;
  /** The command hooks call. `onecrew` unless onecrew is not on PATH. */
  onecrewCommand: string;
  /** Enforcers of your own that rules may name after "Enforced by", beside onecrew's checks and your step ids. A
   * trailing `*` covers a family, e.g. `tools.*`. */
  ruleEnforcers?: string[];
  /** A command of yours that prints those ids, separated by spaces or new lines, so the list cannot drift. */
  ruleEnforcersCommand?: string;
  /** Total size of the always-loaded rule files, in bytes. Rules are context; more of them is not better. */
  rulesBudgetBytes: number;
  /**
   * Keep this project's work on this machine: automatic routing may use only a local model, and a cloud model is
   * refused with the reason. A work item marked sensitive gets the same rule for that item alone.
   */
  sensitive?: boolean;
  /** Shell tools the secret scan may use in addition to the built-in patterns. */
  forbiddenCommitLines: string[];
  /** Where the work map lives. `.todo/` unless that folder is someone else's. */
  workDir: string;
  /** Where the work map's items come from. */
  work: {
    source: 'github' | 'markdown' | 'manual'; repo?: string; labels?: string[]; assignee?: string; markdownFile?: string;
    /** Tasks are kept in `tasks.md` of the work folder only. */
    oneList?: boolean;
    /** Changes here are sent to GitHub, and what a new local task becomes there. */
    push?: boolean; newIssues?: 'ask' | 'auto' | 'never';
  };
  /** May commits and pushes go straight to the base branch? Off by default; a solo repository of documents may turn it on. */
  directToBase: boolean;
  /** Your own commands, available as `onecrew tool <name>` beside the built-in ones. */
  tools: { name: string; description: string; command: string }[];
  /** The agents whose instruction file the kit writes: CLAUDE.md (Claude Code), GEMINI.md (Gemini CLI), AGENTS.md
   * (OpenAI Codex, and other agents that read it). All three by default; every one points at the same rules. */
  agents?: ('claude' | 'gemini' | 'codex')[];
  /** How `onecrew tests` runs: retries (0 unless you choose; a pass after a retry is reported as flaky), a time limit, and
   * the services end-to-end suites need (started through onecrew when not already running, then stopped again). */
  tests?: {
    retries?: number; timeoutMinutes?: number;
    /** Paths whose change runs a project's whole suite, as globs. Replaces the built-in list (migrations, sign-in, permissions). */
    escalate?: string[];
    /** Paths no test covers on purpose, as globs: changing one names it instead of running everything. */
    untested?: string[];
    /** `--changed` follows this many links between files from a change; unset follows them all. Fewer is faster and can miss more. */
    steps?: number;
    /** How many test files a change does not reach join each `--changed` run in turn, to find what the choice misses. 2 unless you choose; 0 for none. */
    rotate?: number;
    /** How many projects' suites or steps run at once; by default half the processors, 4 at most. 1 runs one at a time. */
    jobs?: number;
    e2e?: { needs: string[]; url?: string; timeoutSec?: number };
  };
  /** The local Ollama server this project uses: its host (bare `host:port` is allowed) and the model pointed at.
   * `OLLAMA_HOST` is honored when no host is set; no account and no key exist for Ollama. */
  ollama?: { host?: string; model?: string };
}

export interface Step {
  id: string;
  command: string;
  /** Where it runs, relative to the root: set for a project's own steps. */
  dir?: string;
  /** Only when a changed file matches one of these globs. Empty means always. */
  when?: string[];
}

export const PRESETS: Record<Exclude<Preset, 'custom'>, { title: string; summary: string; packs: PackId[]; overrides: Partial<StandardsOptions> }> = {
  minimal: {
    title: 'Minimal', summary: 'A few safety rules only. Nothing to look after.',
    packs: ['core', 'continuity', 'agent-hooks'],
    overrides: { approvalGate: false, docsImpact: false },
  },
  standard: {
    title: 'Standard (recommended)', summary: 'Safety rules, a documents folder and notes on changes. Right for most.',
    packs: ['core', 'continuity', 'docs', 'changes', 'skills', 'agent-hooks'],
    overrides: { approvalGate: true, docsImpact: false },
  },
  strict: {
    title: 'Strict', summary: 'Everything, and checks that stop work that breaks a rule.',
    packs: ['core', 'continuity', 'docs', 'changes', 'skills', 'agent-hooks', 'git-hooks', 'ci', 'boundary'],
    overrides: { approvalGate: true, docsImpact: true },
  },
};

export const DEFAULT_PROTECTED: ProtectedPath[] = [
  { glob: '**/*.generated.*', why: 'a generated file: the next build overwrites this edit', instead: 'Edit the generator and run it again.' },
  { glob: '**/package-lock.json', why: 'a resolved lockfile', instead: 'Change package.json and run the package manager.' },
  { glob: '**/pnpm-lock.yaml', why: 'a resolved lockfile', instead: 'Change package.json and run pnpm install.' },
  { glob: '**/yarn.lock', why: 'a resolved lockfile', instead: 'Change package.json and run yarn.' },
  { glob: '**/*.lock', why: 'a resolved lockfile', instead: 'Use the package manager to change dependencies.' },
  { glob: '**/.env', why: 'a local secrets file', instead: 'Ask the person who owns the secrets; never write them into the repository.' },
  { glob: '**/.env.*', why: 'a local secrets file', instead: 'Edit a .env.example with placeholder values instead.' },
  { glob: '**/*.pem', why: 'a private key', instead: 'Keys are never created or edited by an agent.' },
];

export const DEFAULT_FORBIDDEN_LINES = [
  '^\\s*co-authored-by:\\s*(claude|anthropic|chatgpt|openai|copilot|cursor|codex|gemini)',
  'generated (with|by)\\s+\\[?(claude|chatgpt|copilot|cursor|codex|gemini)',
  '^\\s*(session|claude)[ -]?(url|link)\\s*:',
];

export function defaultOptions(project: string, preset: Exclude<Preset, 'custom'> = 'standard'): StandardsOptions {
  const p = PRESETS[preset];
  return {
    version: 1, project, preset, packs: [...p.packs],
    forbidAgentSignatures: false, approvalGate: true, commitOnlyWhenAsked: true, docsImpact: false,
    protectedPaths: DEFAULT_PROTECTED.map((x) => ({ ...x })),
    docsImpactRules: [],
    steps: { fast: [], full: [], pr: [] },
    linkCheckSkip: [],
    agentPointers: true,
    sessionHook: false,
    slowChecks: 'background',
    boundaryTerms: ['pricing', 'price list', 'roadmap', 'fundraising', 'investor', 'market size', 'revenue', 'runway'],
    baseBranch: 'main', onecrewCommand: 'onecrew', rulesBudgetBytes: 24000,
    forbiddenCommitLines: [...DEFAULT_FORBIDDEN_LINES],
    workDir: '.todo', work: { source: 'manual' }, directToBase: false, tools: [], agents: ['claude', 'gemini', 'codex'],
    ...p.overrides,
  };
}

export { LOCK_FILE, OPTIONS_FILE };

export function loadOptions(root: string): StandardsOptions | null {
  const file = join(root, OPTIONS_FILE);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StandardsOptions>;
    const base = defaultOptions(raw.project ?? 'project');
    return { ...base, ...raw, steps: { ...base.steps, ...(raw.steps ?? {}) } } as StandardsOptions;
  } catch {
    return null;
  }
}

/** Steps run in the repository's folder, and the file is committed: a path of this computer in one becomes a path from that folder. */
const portable = (root: string, steps: readonly Step[]): Step[] => steps.map((s) => ({ ...s, command: [`${root}\\`, `${root}/`, `${root.replaceAll('\\', '/')}/`].reduce((c, at) => (c.includes(at) ? c.split(at).join('') : c), s.command) }));

/**
 * Commands written from here were chosen on this computer, so they may run on it. A repository whose commands nobody has
 * allowed yet stays that way: changing one of its settings is not a yes to what it came with.
 */
export function saveOptions(root: string, o: StandardsOptions): void {
  const before = loadOptions(root);
  const keep = !before || checksAllowed(root, before);
  const shared = { ...o, steps: { fast: portable(root, o.steps.fast), full: portable(root, o.steps.full), pr: portable(root, o.steps.pr) } };
  writeJsonAtomic(join(root, OPTIONS_FILE), shared);
  if (keep) allowChecks(root, shared);
}

export function applyPreset(o: StandardsOptions, preset: Exclude<Preset, 'custom'>): StandardsOptions {
  const p = PRESETS[preset];
  return { ...o, preset, packs: [...p.packs], ...p.overrides };
}

/** Steps worth suggesting from what the project already defines (never run without being confirmed). */
export function suggestSteps(scripts: { name: string; command: string }[]): { fast: Step[]; full: Step[]; pr: Step[] } {
  const by = (re: RegExp) => scripts.find((s) => re.test(s.name));
  const fast: Step[] = [];
  const full: Step[] = [];
  for (const [id, re] of [['format', /^(format|fmt|prettier)(:check)?$/i], ['lint', /^lint$/i], ['types', /^(typecheck|types|tsc)$/i]] as const) {
    const s = by(re);
    if (s) { fast.push({ id, command: s.command }); full.push({ id, command: s.command }); }
  }
  const test = by(/^test(:unit)?$/i);
  if (test) full.push({ id: 'test', command: test.command });
  const build = by(/^build$/i);
  if (build) full.push({ id: 'build', command: build.command });
  return { fast, full, pr: [...full] };
}
