/**
 * `onecrew setup`: the guided first-run flow. Every step says what it is for and what it will change before asking,
 * shows the default in brackets, and nothing is written until the final confirmation.
 *
 * The flow only gathers choices; initWorkspace() applies them. Questions carry a stable key so tests and `--yes`
 * can answer them without depending on wording.
 */
import { VERSION } from './daemon/supervisor.ts';
import { projectsCommand } from './projects.ts';
import { assetsCommand } from './assets/cli.ts';
import { SYMBOLS } from './assets/brand.ts';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { sep, relative, basename, dirname, join, resolve } from 'node:path';
import { bizLayout, kebab, listProducts, scaffoldProduct } from './business/docs.ts';
import { companyName, companyOsName, findCompanyOs, loadCompany, neighbours, planRename, remoteOf } from './company/identity.ts';
import type { Neighbours } from './company/identity.ts';
import { initWorkspace } from './init.ts';
import type { InitOptions, InitResult } from './init.ts';
import { dataHome, workspacePaths } from './paths.ts';
import { runCapture } from './proc.ts';
import { ACCOUNT_AGENTS, describeSetting, detectAll } from './agents/providers.ts';
import { ensureInstalled } from './agents/ensure.ts';
import { addAccount } from './agentpane/connect.ts';
import { PROVIDER_BIN } from './agentops/providers.ts';
import { interactive } from './agentops/cli.ts';
import { OLLAMA_INSTALL, ollamaState, type OllamaState } from './agents/ollama.ts';
import { discoverScripts } from './scripts.ts';
import { registeredWorkspaceFor } from './workspace.ts';
import { topLevel as gitTopLevel } from './git/git.ts';
import { projectRole } from './project-kind.ts';
import { COMPANION_ROLES, COMPANION_SUFFIXES, discoverProjects, findWorkspaceRoot, guessCompanion, nearbyCompanions, defaultCompanionPath, loadConfig } from './workspace.ts';
import type { Config, ExtraProject } from './workspace.ts';
import { defaultName, detectStart, howItStarts, newProject, whatIsThere } from './projects.ts';
import { isDatabaseFolder } from './stacks.ts';
import { ACTIONS, detectExisting, installStandards } from './standards/install.ts';
import type { Action } from './standards/install.ts';
import { PACKS, PRESETS, applyPreset, defaultOptions, loadOptions } from './standards/options.ts';
import type { PackId, Preset, StandardsOptions } from './standards/options.ts';
import { checkSteps, projectTests } from './testing/steps.ts';
import { allowChecks, checkCommands } from './trust.ts';
import { findTaskLists, moveTaskLists, syncTasksFile } from './work/tasks.ts';
import { currentSession, storeFor } from './work/brief.ts';
import type { Provider } from './capacity/accounts.ts';
import { ROUTE_PROVIDERS } from './routing/route.ts';
import { PRESETS as MODEL_PRESETS, presetPolicy, savePersonalPolicy } from './routing/policy.ts';
import { scaffoldOut } from './site/cli.ts';
import { inspectSite } from './site/existing.ts';
import { checkVisibility } from './site/visibility.ts';
import { boardCommand } from './board/cli.ts';
import { BOARD_FILE } from './board/config.ts';
import { TEMPLATES } from './board/template.ts';
import { ghCli, type Gh } from './git/github.ts';
import { readPlan, type Mode as StorageMode } from './storage/plan.ts';
import { runCompanySetup, saveStoragePlan, type CompanySetupIO } from './company/setup.ts';
import { signInChecker } from './agents/sign-in.ts';
import type { AgentProviderId } from './agents/providers.ts';
import type { SetupProgress } from './setup-progress.ts';
import { choice, type SetupEvent, type SetupForm } from './setup-show.ts';
import { recordsLines, recordsState } from './company/home.ts';
import { which } from './agents/providers.ts';
import { AgentOpsStore } from './agentops/store.ts';
import { DEFAULT_FILTER, type FreeFilter } from './routing/trust.ts';

export interface SetupIO {
  say: (text: string) => void;
  /** `key` identifies the question; an empty answer means "take the default". */
  ask: (question: string, key: string, form?: SetupForm) => Promise<string>;
  /** What a page draws its steps from. Absent in a terminal, which reads the printed words. */
  show?: (e: SetupEvent) => void;
  /** Whether a local Ollama server answers, so the assistant step can say it. Replaced in tests. */
  ollama?: () => Promise<OllamaState | null>;
  /** Whether OpenCode, whose free models can carry on, is installed here. */
  openCode?: () => Promise<boolean>;
  /** Installs a missing coding agent. Absent uses the real npm installer; tests say what happens without installing. */
  ensure?: (tool: { name: string; command: string; install?: string }, out: (line: string) => void) => Promise<string | null>;
  /** Runs a provider's own sign-in screen interactively. Absent uses the same runner `onecrew account login` uses. */
  spawnInteractive?: (cmd: string, args: string[]) => Promise<number>;
  /**
   * Gives the keyboard and the screen to another program for the length of `body`: setup stops reading keys, and a
   * Ctrl+C meant for that program does not end setup. Absent runs `body` as it is (tests, and no terminal).
   */
  handOver?: <T>(body: () => Promise<T>) => Promise<T>;
  /** Whether a provider is signed in with an account. Absent asks the program where it can, else looks for its file. */
  signedIn?: (provider: AgentProviderId, path: string | null) => Promise<boolean> | boolean;
  /** Where the answers of an unfinished setup are kept. Absent keeps none (tests, and `--yes`). */
  progress?: SetupProgress;
  /** Which coding agents are installed. Absent looks on PATH. */
  detect?: () => ReturnType<typeof detectAll>;
  /** The GitHub CLI for the project board step. Absent runs the real `gh`; tests pass a fake project. */
  gh?: Gh;
  /** GitHub, the repository list and the Drive for the Company OS step. Absent uses the real ones; tests pass stand-ins. */
  company?: Pick<CompanySetupIO, 'api' | 'repos' | 'drive'>;
  /** Starts the project and runs the first check once a short setup is saved. Absent does neither (tests). */
  finish?: (root: string, o: { start?: string; check: boolean }) => Promise<void> | void;
}

export interface SetupOptions {
  cwd: string;
  /** Use every default without asking (still prints each step). */
  yes: boolean;
  /** What is being set up. Absent asks; `--yes` and a flag about a company folder go through every step. */
  scope?: 'repository' | 'company';
  /** Flags given on the command line pre-answer the matching steps. */
  preset?: Partial<Pick<InitOptions, 'paths' | 'names' | 'skip' | 'singleRepo' | 'create' | 'defaults' | 'checkCommand'>> & { standards?: Exclude<Preset, 'custom'> | 'skip'; company?: InitOptions['company'] | null; product?: string };
}

/** Steps of the whole setup; one repository alone takes three. */
const EVERY = 11;
const SHORT_STEPS = ['Your coding agent', 'A few rules for it', 'Check and save'];
const EVERY_STEP = ['Your computer', 'Your project folder', 'Extra folders', 'Your projects', 'Start automatically', 'Testing and the live screen', 'Your AI assistants', 'Rules for your AI assistant', 'Shared to-do list', 'Company OS', 'Check and save'];
const RULE = '─'.repeat(64);

/** The person left the questions; nothing has been written. */
export class Cancelled extends Error {
  constructor() { super('cancelled; nothing was saved'); }
}

/** Thrown to run the questions again, asking only those `live` names; the others repeat their earlier answer. */
class Revisit {
  readonly live: (id: string, step: number) => boolean;
  constructor(live: (id: string, step: number) => boolean) { this.live = live; }
}

/** Answers that are never kept for a later run: the final yes is given fresh, and a sign-in is offered again. */
const notKept = (id: string): boolean => id.startsWith('confirm#') || id.startsWith('signin:');

export async function runSetup(io: SetupIO, o: SetupOptions): Promise<InitResult | null> {
  // Nothing is written before the review, so going back is running the questions again with the answers remembered.
  const memory = new Map<string, string>();
  let tools: Promise<ToolCheck[]> | undefined;
  let found: ReturnType<typeof detectAll> | undefined;
  const checker = signInChecker();
  const progress = o.yes ? undefined : io.progress;
  const probes: Probes = {
    tools: () => (tools ??= checkTools()), agents: () => (found ??= (io.detect ?? detectAll)()), ollama: () => io.ollama?.() ?? ollamaState(),
    openCode: () => io.openCode?.() ?? which('opencode').then(Boolean),
    signedIn: async (id, path) => (io.signedIn ? io.signedIn(id, path) : checker.signedIn(id, path)),
    signInCommand: checker.command,
    keep: progress ? (step) => progress.save(Object.fromEntries([...memory].filter(([id]) => !notKept(id))), step) : () => undefined,
    signInsTried: new Set(),
    unlocked: new Set(),
    signIns: new Map(),
    keeping: !!progress,
  };
  let live: Revisit['live'] = () => true;
  let again = false;
  const saved = progress?.load();
  if (progress && saved) {
    // A run left unfinished: its answers come back, and the person picks between going on and a clean start.
    const when = new Date(saved.savedAt);
    io.say(`\nOneCrew OS ${VERSION} · Setup\n${RULE}`);
    io.say(`You started setup here before${Number.isNaN(when.getTime()) ? '' : ` (${when.toLocaleString()})`} and got to step ${saved.step}.`);
    io.say('Your answers were kept on this computer. Nothing in your project was changed.');
    io.say('    1) Continue where I left off');
    io.say('    2) Start over');
    let pick = '';
    for (let tries = 0; tries < 3 && !pick; tries++) {
      const a = (await io.ask('  Type 1 or 2 (Enter = 1) ', 'resume', { label: `You started this before and got to step ${saved.step}`, help: 'Your answers were kept on this computer. Nothing in your project was changed.', kind: 'choice', value: '1', options: [{ value: '1', label: 'Continue where I left off' }, { value: '2', label: 'Start over' }] })).trim().toLowerCase();
      if (/^(quit|exit)$/.test(a)) throw new Cancelled();
      if (!a || /^(1|c|continue)$/.test(a)) pick = 'continue';
      else if (/^(2|s|start over|restart)$/.test(a)) pick = 'restart';
      else io.say(`  "${a}" is not one of the choices.`);
    }
    if (pick === 'restart') { progress.clear(); io.say('  Starting over. The kept answers were removed.'); }
    else {
      for (const [id, value] of Object.entries(saved.answers)) if (!notKept(id)) memory.set(id, value);
      // Questions answered before are passed through quietly; the first one without an answer is asked.
      live = (id) => !memory.has(id);
      again = true;
      io.say('  Continuing. Your earlier answers are used again; type back at any question to change the one before it.');
    }
  }
  for (;; again = true) {
    try {
      const result = await questions(io, o, memory, live, again, probes);
      if (result) progress?.clear();
      return result;
    } catch (err) {
      if (!(err instanceof Revisit)) throw err;
      live = err.live;
    }
  }
}

interface Probes {
  /** Steps the person reopened from the review: asked again even though they were already set. */
  unlocked: Set<number>;
  tools: () => Promise<ToolCheck[]>;
  agents: () => ReturnType<typeof detectAll>;
  /** Whether a local Ollama server answers. Replaced in tests so setup can be driven without one. */
  ollama: () => Promise<OllamaState | null>;
  openCode: () => Promise<boolean>;
  /** Whether a provider is signed in with an account. */
  signedIn: (id: AgentProviderId, path: string | null) => Promise<boolean>;
  /** The arguments that open a provider's sign-in, and what to tell the person about it. */
  signInCommand: (id: AgentProviderId, path: string | null) => Promise<{ args: string[]; hint: string }>;
  /** Keeps the answers so far on this computer, after each answer. */
  keep: (step: number) => void;
  /** Providers whose sign-in screen was opened in this run, so going back does not open it again unasked. */
  signInsTried: Set<string>;
  /** Which providers were found signed in, by id, filled the first time the assistants step runs. */
  signIns: Map<string, boolean>;
  /** Whether answers are kept between runs. */
  keeping: boolean;
}

async function questions(io: SetupIO, o: SetupOptions, memory: Map<string, string>, live: Revisit['live'], again: boolean, probes: Probes): Promise<InitResult | null> {
  // While earlier answers are being repeated, what the screens say is held back until a question is really asked.
  let quiet = again;
  let held: string[] = [];
  let heading = '';
  let current = 0;
  let total = EVERY;
  /** Whether the last answer was typed now, rather than repeated from an earlier run of the questions. */
  let askedNow = false;
  const seen = new Map<string, number>();
  const trail: string[] = [];
  const say = (text: string) => { if (quiet) held.push(text); else io.say(text); };
  const ask: Ask = async (q, key, fallback = '', form) => {
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const id = `${key}#${nth}`;
    const before = memory.get(id);
    if (before !== undefined && !live(id, current)) {
      trail.push(id);
      quiet = true;
      held = [];
      askedNow = false;
      return before || fallback;
    }
    askedNow = true;
    if (quiet) {
      quiet = false;
      for (const line of [heading, ...held]) io.say(line);
    }
    if (before) io.say(`  your earlier answer: ${before}   (Enter keeps it)`);
    for (;;) {
      const typed = (await io.ask(q, key, form && before ? { ...form, value: before } : form)).trim();
      if (!o.yes && /^(quit|exit)$/i.test(typed)) throw new Cancelled();
      if (!o.yes && /^(back|<)$/i.test(typed)) {
        const previous = trail.at(-1);
        if (!previous) { io.say('  this is the first question; there is nothing to go back to.'); continue; }
        let reached = false;
        throw new Revisit((other) => (reached ||= other === previous));
      }
      const value = typed || before || '';
      memory.set(id, value);
      trail.push(id);
      // Kept after every answer, so leaving by mistake loses nothing that was typed.
      try { probes.keep(current); } catch { /* keeping is a convenience: a full disk never stops setup */ }
      return value || fallback;
    }
  };
  const yesNo = async (q: string, key: string, def: boolean): Promise<boolean> => {
    for (let tries = 0; tries < 3; tries++) {
      const a = (await ask(`${q} (y/n, Enter = ${def ? 'yes' : 'no'}) `, key, '', { label: q.trim(), kind: 'yesno', value: def ? 'y' : 'n' })).toLowerCase();
      if (!a) return def;
      if (/^(y|yes|true|1)$/.test(a)) return true;
      if (/^(n|no|false|0)$/.test(a)) return false;
      say('  Please type y or n.');
    }
    return def;
  };
  const choose: Choose = async (question, key, options, def, names = []) => {
    say(`\n  ${question}`);
    options.forEach((text, i) => say(`    ${i + 1}) ${text}`));
    for (let tries = 0; tries < 3; tries++) {
      const a = await ask(`  Type a number from 1 to ${options.length} (Enter = ${def}) `, key, String(def), { label: question.trim(), kind: 'choice', value: String(def), options: options.map((text, i) => choice(String(i + 1), text)) });
      const n = Number(a);
      if ((Number.isInteger(n) && n >= 1 && n <= options.length) || names.includes(a.toLowerCase())) return a;
      say(`  "${a}" is not one of the choices.`);
    }
    return String(def);
  };
  const step = (n: number, title: string, why: string) => {
    current = n;
    io.show?.({ part: n, titles: total === EVERY ? EVERY_STEP : SHORT_STEPS, why: why.replace(/\n/g, ' '), saves: 'end' });
    heading = `\n${RULE}\nStep ${n} of ${total}: ${title}\n${why}\n${RULE}`;
    held = [];
    if (!quiet) io.say(heading);
  };

  // Just this repository -------------------------------------------------------------------------------------------
  // The first setup of one repository asks four questions at most. Everything a company needs waits behind `--all`.
  const shortSetup = async (root: string): Promise<InitResult | null> => {
    const config: Config = { ...loadConfig(workspacePaths(root).config) };
    const found = discoverProjects(root, config);
    const suites = projectTests(root);
    const startable = found.filter((p) => p.kind === 'dev-run' || p.startScript || p.command || p.members?.length);
    const roles: Record<string, 'app' | 'library'> = { ...config.projectRoles };
    for (const p of startable) if (p.dir !== root && !roles[p.name] && projectRole(p.dir).role === 'library') roles[p.name] = 'library';
    const inside = startable.filter((p) => p.dir !== root);
    const runs = (inside.length ? inside : startable).filter((p) => roles[p.name] !== 'library' && !p.group);

    // 1
    total = 3;
    step(1, 'Your coding agent', 'The AI that helps you write code. It uses your own account.\nOneCrew OS never sees your password.');
    const agents = await probes.agents();
    const at = (id: string): string | null => agents.find((d) => d.id === id)?.path ?? null;
    if (!probes.signIns.size) await Promise.all(ACCOUNT_AGENTS.map(async (p) => { probes.signIns.set(p.id, at(p.id) ? await probes.signedIn(p.id, at(p.id)).catch(() => false) : false); }));
    const stands = (p: (typeof ACCOUNT_AGENTS)[number]): string => (!at(p.id) ? 'not installed yet' : probes.signIns.get(p.id) ? 'installed, signed in' : 'installed');
    const best = [ACCOUNT_AGENTS.findIndex((p) => probes.signIns.get(p.id)), ACCOUNT_AGENTS.findIndex((p) => at(p.id))].find((i) => i >= 0) ?? ACCOUNT_AGENTS.length;
    const pick = Number(await choose('Which one do you use here?', 'agent', [...ACCOUNT_AGENTS.map((p) => `${p.name.padEnd(Math.max(...ACCOUNT_AGENTS.map((x) => x.name.length)) + 1)} ${stands(p)}`), 'None for now'], best + 1));
    const agent = ACCOUNT_AGENTS[pick - 1];
    const signedIn = !!agent && !!probes.signIns.get(agent.id);
    const extra: Partial<Config> = {
      agent: { provider: agent?.id ?? 'claude', auth: signedIn ? 'cli' : agent?.keyEnv.some((k) => !!process.env[k]) ? 'apikey' : 'later' },
      ...(Object.keys(roles).length ? { projectRoles: roles } : {}),
    };

    // 2
    step(2, 'A few rules for it', 'Ordinary files in this repository. You can edit them, and one you changed is never overwritten.');
    const existing = loadOptions(root);
    let kit: { options: StandardsOptions; actions: Partial<Record<PackId, Action>>; adds: number } | null = null;
    const rules = Number(await choose('Add them?', 'rules', [
      'Yes: secrets and lock files are not edited by an agent, work carries over to the next session, and nothing is called done unchecked',
      'No rules for now',
      ...(existing ? ['Keep what I have now'] : []),
    ], existing ? 3 : o.yes ? 2 : 1));
    if (rules === 1 || (rules === 3 && existing)) {
      const options = existing ?? applyPreset(defaultOptions(basename(root) || 'project', 'minimal'), 'minimal');
      const reads = agent?.instructions === 'CLAUDE.md' ? 'claude' : agent?.instructions === 'GEMINI.md' ? 'gemini' : 'codex';
      if (!existing && agent) options.agents = [reads];
      if (!options.steps.fast.length && !options.steps.full.length) options.steps = checkSteps(root);
      const detection = detectExisting(root, options, kitProjects(root, found));
      const packs = detection.packs.filter((d) => options.packs.includes(d.pack));
      kit = { options, actions: Object.fromEntries(packs.map((d) => [d.pack, d.recommend])), adds: packs.reduce((n, d) => n + (d.recommend === 'keep' ? 0 : d.files.filter((f) => f.state === 'missing').length), 0) };
    }

    // 3
    step(3, 'Check and save', 'Nothing has been written yet.');
    const first = runs[0];
    const wide = Math.max(12, ...suites.map((s) => s.project.length + 6));
    const review: { step?: number; label: string; value: string }[] = [
      { label: 'folder', value: root }, { label: 'coding agent', value: agent ? `${agent.name}, ${stands(agent)}` : 'none for now' },
      { label: 'rules', value: kit ? (rules === 3 ? 'as they are now' : `${kit.adds} new file${kit.adds === 1 ? '' : 's'} in this repository`) : 'none' },
      ...(suites.length ? suites.map((s) => ({ label: `test ${s.project}`, value: s.command })) : [{ label: 'tests', value: 'none found' }]),
    ];
    say('');
    for (const r of review) say(`  ${r.label.padEnd(wide)}  ${r.value}`);
    const commands = kit ? checkCommands(root, kit.options) : [];
    if (commands.length) say(`\n  The checks may run ${commands.length === 1 ? 'this command' : 'these commands'} on this computer:`);
    for (const c of commands) say(`    ${c}`);
    if (commands.length) review.push({ label: 'checks may run', value: commands.join('\n') });
    for (;;) {
      const a = (await ask(first ? `Press Enter to save and start ${first.name}. s = save only, n = cancel: ` : 'Press Enter to save, n = cancel: ', 'confirm', '', {
        label: 'Is this right?', kind: 'choice', value: '', review, options: [{ value: '', label: first ? `Save and start ${first.name}` : 'Save' }, ...(first ? [{ value: 's', label: 'Save only' }] : []), { value: 'n', label: 'Do not save' }],
      })).toLowerCase();
      memory.delete(`confirm#${(seen.get('confirm') ?? 1) - 1}`);
      if (/^(n|no|cancel)$/.test(a)) { say('Nothing was saved. Run onecrew setup again whenever you like.'); return null; }
      if (/^(|y|yes|s|save)$/.test(a)) {
        // Folders of another setup are kept as they are; none is looked for or made.
        const kept = Object.fromEntries(COMPANION_ROLES.flatMap((r) => (config.companions?.[r] ? [[r, config.companions[r]!]] : []))) as InitOptions['paths'];
        const check = suites.length === 1 ? suites[0]!.dir === root ? suites[0]!.command : undefined : undefined;
        const result = initWorkspace({ root, cwd: o.cwd, paths: kept, names: {}, skip: COMPANION_ROLES.filter((r) => !kept[r]), singleRepo: false, create: false, ...(check && !config.checkCommand ? { checkCommand: check } : {}), extra });
        if (agent && signedIn) addAccount(agent.id, undefined, undefined, true);
        if (kit) {
          const r = installStandards(root, kit.options, { actions: kit.actions, projects: kitProjects(root, found) });
          allowChecks(root, kit.options);
          say(`\nSaved. ${r.written.length} file${r.written.length === 1 ? '' : 's'} added${r.adopted.length + r.left.length ? `, and ${r.adopted.length + r.left.length} of your own kept as they were` : ''}.`);
          for (const n of r.notes) say(`  ${n}`);
          if (kit.options.work.oneList) syncTasksFile(storeFor(root, kit.options), { session: currentSession(root), agent: 'human' });
        } else say('\nSaved.');
        if (agent && !at(agent.id)) say(`  ${agent.name} is not installed yet: ${agent.install ?? agent.command}`);
        else if (agent && !signedIn) say(`  ${agent.name} is not signed in here yet: onecrew account login ${agent.id}`);
        if (io.finish) await io.finish(root, { ...(first && !/^s/.test(a) ? { start: first.name } : {}), check: !!kit });
        say('\nNext:');
        if (agent) say(`  onecrew agent start ${agent.id.padEnd(8)} work with ${agent.name} here`);
        say('  onecrew                      open the workspace');
        say('  onecrew next                 see what to do next');
        say('\nLater, when you want them:');
        say('  onecrew setup --all          every step: business, picture and website folders, what starts by itself, a to-do list matched with GitHub');
        say('  onecrew company setup        people, GitHub organization, shared documents and Drive');
        say('  onecrew uninstall            take OneCrew OS out of this repository');
        return result;
      }
      say(`  Press Enter${first ? ', s' : ''} or n.`);
    }
  };

  // 1 ---------------------------------------------------------------------------------------------------------------
  say(`\nOneCrew OS ${VERSION} · Setup\n${RULE}`);
  say(`Nothing is written until the last step.${probes.keeping ? '\nIf you stop, your answers are kept, and next time you can go on or start over.' : ''}\n`);
  say('  Enter    accepts the suggested answer, so you can just keep pressing it');
  say('  back     returns to the previous question');
  say('  quit     or Ctrl+C leaves without saving');
  const here = registeredWorkspaceFor(o.cwd) ?? gitTopLevel(o.cwd) ?? findWorkspaceRoot(o.cwd) ?? resolve(o.cwd);
  let scope = o.scope ?? (o.yes ? 'company' : undefined);
  if (!scope) {
    say(`\n  This repository: ${here}`);
    const inside = discoverProjects(here, {}).filter((p) => !p.group);
    for (const p of inside.slice(0, 8)) say(`    ${p.name.padEnd(16)} ${howItStarts(p)}`);
    if (inside.length > 8) say(`    and ${inside.length - 8} more`);
    if (!inside.length) say('    Nothing to run was found yet. That is fine.');
    scope = await choose('What are you setting up?', 'scope', [
      'Just this repository: three short steps',
      'A whole company: this repository, and its business, picture and website folders, people and shared documents',
    ], 1) === '2' ? 'company' : 'repository';
  }
  if (scope === 'repository') return shortSetup(here);
  say(`\n${EVERY} short steps.`);
  step(1, 'Your computer', 'A quick look at what is installed. You do not need to do anything.');
  for (const t of await probes.tools()) {
    const version = /\d+(\.\d+){1,2}/.exec(t.detail)?.[0] ?? '';
    const use = /\(([^()]*)\)\s*$/.exec(t.detail)?.[1] ?? '';
    say(`  ${(t.ok ? 'ok' : 'missing').padEnd(8)} ${t.name.padEnd(12)} ${version.padEnd(12)} ${use.replace('onecrew', 'OneCrew OS').replace('dev-run launchers', 'runs your start scripts')}`);
  }

  // 2 ---------------------------------------------------------------------------------------------------------------
  step(2, 'Your project folder', 'Where your project lives on this computer.');
  // Inside a git repository the repository is the guess (unless a registered workspace holds it): climbing to the
  // nearest ancestor with projects could land in a home or temp folder that happens to hold other projects.
  const guess = here;
  if (loadOptions(guess)) say(`  onecrew is already set up in ${guess}. Run setup only to change something; otherwise press Ctrl+C and run: onecrew deck`);
  let root = '';
  // A mistyped path is asked again rather than ending the setup.
  for (let tries = 0; tries < 3 && !root; tries++) {
    say(`\n  Folder   ${guess}`);
    const typed = resolve(o.cwd, await ask('Press Enter to use this folder, or type another one: ', 'root', guess, { label: 'Where is your project?', help: 'The folder on this computer that holds it.', kind: 'text', value: guess }));
    if (existsSync(typed)) root = typed;
    else say(`  there is no folder at ${typed}. Press Enter for the one shown above, or type a folder that exists.`);
  }
  if (!root) { say('Nothing was saved. Run onecrew setup again whenever you like.'); return null; }
  const config: Config = { ...loadConfig(workspacePaths(root).config) };
  const found = discoverProjects(root, {});
  if (!found.length) say('  Nothing to run was found yet. That is fine.');
  for (const p of found.filter((x) => !x.group)) {
    const n = discoverScripts(p.dir).length;
    // A dev-run project starts through its launcher, so its own script count says nothing useful.
    const how = p.kind === 'dev-run' ? 'ready to run' : `${n} command${n === 1 ? '' : 's'} found`;
    say(p.dir === root && found.length > 1 ? `\n  The folder itself also has ${n} shared command${n === 1 ? '' : 's'} (it is not a project).` : `  ${p.name.padEnd(14)} ${p.dir === root ? '(your project folder)  ' : ''}${how}`);
  }

  // What an earlier setup already saved. A repeat run keeps all of it, says so at each step, and asks again only about
  // the steps the person names (or a flag answers).
  const before: Record<number, string> = {};
  const kitBefore = loadOptions(root);
  const companionsBefore = config.companions ?? {};
  if (config.company || Object.keys(companionsBefore).length) {
    before[3] = [config.company ? `company ${config.company.name}${config.product ? `, product ${config.product}` : ''}` : 'no company recorded (name step 3 to add one)',
      ...COMPANION_ROLES.filter((r) => companionsBefore[r] !== undefined).map((r) => `${r}: ${companionsBefore[r] ?? 'none'}`)].join('; ');
  }
  if (config.defaultProjects?.length) before[4] = `\`start\` runs ${config.defaultProjects.join(', ')}`;
  if (config.autoStart) before[5] = `starts itself: ${config.autoStart.join(', ') || 'none'}`;
  if (config.checkCommand !== undefined || config.autoDash !== undefined) before[6] = `test command ${config.checkCommand ?? 'not set'}; live screen ${config.autoDash === false ? 'only when you ask' : 'shown after start'}`;
  if (config.agent) before[7] = describeSetting(config.agent);
  if (kitBefore) before[8] = `rules ${kitBefore.preset}, and the to-do list as it is`;
  const keep = new Set<number>(Object.keys(before).map(Number));
  // A flag answers its step, so that step is not "kept".
  const pre = o.preset;
  if (pre && (Object.keys(pre.paths ?? {}).length || Object.keys(pre.names ?? {}).length || pre.skip?.length || pre.singleRepo || pre.company !== undefined || pre.product)) keep.delete(3);
  if (pre?.defaults) keep.delete(4);
  if (pre?.checkCommand) keep.delete(6);
  if (pre?.standards) keep.delete(8);
  if (keep.size) {
    say('\n  Already set up here. Nothing below is asked again unless you choose it:');
    for (const n of keep) say(`    [${n}] ${before[n]}`);
    for (let tries = 0; tries < 3; tries++) {
      const a = o.yes ? '' : (await ask('  Enter = keep all of these as they are. Or type the step numbers to change, such as 3,7: ', 'again', '', { label: 'This is set up already. What do you want to change?', help: 'Tick what to go through again. Everything else stays as it is.', kind: 'checks', none: '', options: [...keep].map((n) => ({ value: String(n), label: EVERY_STEP[n - 1]!, note: before[n]! })) })).trim();
      const nums = a ? a.split(/[\s,]+/).map(Number) : [];
      if (nums.every((n) => keep.has(n) || (n === 9 && keep.has(8)))) { for (const n of nums) keep.delete(n === 9 ? 8 : n); break; }
      say(`  "${a}" is not one of the steps listed above.`);
    }
  }
  /** True, and says so, when a step is already set and was not reopened. */
  const keeping = (n: number): boolean => {
    if (!keep.has(n) || probes.unlocked.has(n)) return false;
    say(`  Already set, kept as it is: ${before[n]}.\n  To change it, run setup again and name step ${n}.`);
    return true;
  };

  // 3 ---------------------------------------------------------------------------------------------------------------
  step(3, 'Extra folders', 'Optional folders for things that are not code. Not sure? Keep what is suggested.');
  const opts: InitOptions = {
    root, cwd: o.cwd, paths: { ...(o.preset?.paths ?? {}) }, names: { ...(o.preset?.names ?? {}) }, skip: [...(o.preset?.skip ?? [])],
    singleRepo: Boolean(o.preset?.singleRepo), create: o.preset?.create ?? false,
  };
  // Kept folders are used exactly as saved; one that has gone is said and asked about again.
  const keepFolders = keeping(3);
  let company: InitOptions['company'];
  let product: string | undefined;
  if (keepFolders) {
    for (const role of COMPANION_ROLES) {
      const saved = companionsBefore[role];
      if (saved === null) opts.skip.push(role);
      else if (saved && existsSync(saved)) opts.paths[role] = saved;
      else if (saved) say(`  ${role}: ${saved} is not there any more, so you are asked about it again.`);
    }
    if (config.company) { company = config.company; product = config.product; opts.company = company; if (product) opts.product = product; }
  }
  // Where a new folder goes only matters when there is one to create.
  if (!o.preset?.singleRepo && (keepFolders ? COMPANION_ROLES.filter((r) => !opts.skip.includes(r) && !opts.paths[r]) : COMPANION_ROLES).some((r) => !guessCompanion(root, r).path)) {
    opts.singleRepo = (await choose('If a new folder is made, where should it go?', 'layout', [
      'Next to your project folder (recommended) - each one is its own folder, so it can be shared or kept private on its own',
      'Inside your project folder - everything stays in one place and travels with the project',
    ], 1)) === '2';
  }
  // A folder that exists but cannot be read from this account is a fact to state, not a failure to hide.
  const warnUnreadable = (folder: string): void => {
    const at = resolve(o.cwd, folder);
    if (!existsSync(at)) return;
    try { accessSync(at, constants.R_OK); } catch { say(`  ${at} is not readable from this account. It is recorded as the owner configured it; a tool that needs it says so rather than pretend.`); }
  };

  // The company this product belongs to. It is read from the git remote and confirmed: one business repository (the
  // company OS) holds every product's plans, so a product's name is never taken for the company's.
  let around: Neighbours = { same: [], other: [], companions: [] };
  if (!keepFolders && o.preset?.company !== null) {
    const remote = remoteOf(root);
    const owner = remote?.owner ?? config.company?.owner;
    const rec = owner ? loadCompany(owner) : null;
    const guess = o.preset?.company ?? (rec ? { owner: rec.owner, name: rec.name, slug: rec.slug } : config.company ?? (remote ? { owner: remote.owner, ...companyName(remote.owner) } : null));
    let confirmed = o.preset?.company ?? null;
    if (!confirmed) {
      say('\n  COMPANY: one business repository for the whole company, with a folder inside it for each product.');
      const typed = (await ask(guess
        ? `  Your company is ${guess.name}${remote ? ` (the GitHub owner ${remote.owner})` : ''}. Press Enter if that is right, type its name if not, or "none" if this is just you: `
        : '  What is your company called? (Enter = none, this is just you): ', 'company:name', '', { label: 'What is your company called?', kind: 'text', ...(guess ? { value: guess.name, help: remote ? `Found from the GitHub owner ${remote.owner}.` : 'Found from what is on this computer.' } : {}), skip: { value: 'none', label: 'It is just me' } })).trim();
      if (/^(none|no|n)$/i.test(typed)) confirmed = null;
      else if (typed) confirmed = { owner: guess?.owner ?? typed, ...companyName(typed) };
      else confirmed = guess;
    }
    company = confirmed ?? undefined;
    if (company) {
      product = kebab(o.preset?.product ?? config.product ?? basename(root));
      if (!o.preset?.product) {
        const typed = (await ask(`  This repository is the product ${product} of ${company.name}. Press Enter if that is right, or type its name: `, 'company:product', '', { label: `Which product of ${company.name} is this repository?`, kind: 'text', value: product })).trim();
        if (typed) product = kebab(typed);
      }
      around = neighbours(root, company.owner);
      if (around.same.length && !o.yes) {
        say(`\n  Other repositories of ${company.name} beside this one:`);
        around.same.forEach((s, i) => say(`    ${i + 1}) ${s.name}`));
        for (let tries = 0; tries < 3; tries++) {
          const a = (await ask('  Are they products of the same company? Enter = all, "none", or numbers such as 1,3: ', 'company:products', '', { label: `Which of these are products of ${company!.name} too?`, help: 'They are the other repositories beside this one.', kind: 'checks', none: 'none', value: around!.same.map((_, i) => i + 1).join(','), options: around!.same.map((s, i) => ({ value: String(i + 1), label: s.name })) })).trim().toLowerCase();
          const picked = a === '' || a === 'all' ? around.same.map((_, i) => i + 1) : a === 'none' ? [] : a.split(/[\s,]+/).map(Number);
          if (picked.every((n) => Number.isInteger(n) && n >= 1 && n <= around.same.length)) {
            opts.otherProducts = picked.map((n) => ({ name: kebab(around.same[n - 1]!.name), dir: around.same[n - 1]!.dir }));
            break;
          }
          say(`  "${a}" is not one of the numbers above.`);
        }
      }
      const left = around.other.map((x) => `${x.name} (${x.owner ?? 'no GitHub remote'})`);
      if (left.length) say(`  Left out, because they belong to someone else or could not be told: ${left.join(', ')}`);
      opts.company = company;
      opts.product = product;
    }
  }

  for (const role of COMPANION_ROLES) {
    if (opts.skip.includes(role) || opts.paths[role]) { say(`  ${role}: ${opts.paths[role] ?? 'skipped'} (${keepFolders ? 'kept from before' : 'from your options'})`); continue; }
    const g = guessCompanion(root, role);
    if (role === 'business' && company) {
      const osName = companyOsName(company.slug);
      const there = findCompanyOs(loadCompany(company.owner), company.slug, around);
      const at = there.path ?? g.path ?? there.others[0] ?? null;
      say(`\n  COMPANY OS: ${company.name}'s business repository, for plans, prices, finance and decisions.`);
      say(`  ${product} gets ${osName}/products/${product}/; company-wide things (legal, hiring, brand voice) go in ${osName}/company/.`);
      say('  Best as its own private repository, so developers who do not need plans and prices cannot read them.');
      type Act = 'use' | 'rename' | 'other' | 'create' | 'none';
      const choices: { label: string; act: Act }[] = [];
      if (at) {
        choices.push({ label: `Use ${at} as it is`, act: 'use' });
        const sibling = dirname(resolve(at)) === dirname(resolve(root)) && existsSync(join(at, '.git'));
        if (sibling && basename(at).toLowerCase() !== osName.toLowerCase() && !o.yes) choices.push({ label: `Rename it to ${osName} (the folder and the GitHub repository; you see the plan and confirm first)`, act: 'rename' });
      }
      choices.push({ label: `Make a new one: ${osName}`, act: 'create' }, { label: 'Use a different folder', act: 'other' }, { label: 'I do not want one', act: 'none' });
      const def = at ? 1 : o.yes ? choices.length : choices.findIndex((c) => c.act === 'create') + 1;
      const act = choices[Number(await choose(at ? `A private repository for plans, prices and decisions. We found one: ${at}` : 'A private repository for plans, prices and decisions. You do not have one yet.', 'company:os', choices.map((c) => c.label), def)) - 1]?.act ?? 'none';
      if (act === 'none') opts.skip.push(role);
      else if (act === 'other') {
        const p = await ask('  Type the folder (Enter = I do not want one): ', 'company:os:path', '', { label: 'Where is the company repository on this computer?', kind: 'text', skip: { value: '', label: 'I do not want one' } });
        if (!p) opts.skip.push(role);
        else {
          opts.paths[role] = p;
          if (!existsSync(resolve(o.cwd, p))) { opts.create = true; say(`  ${resolve(o.cwd, p)} does not exist yet; it will be created.`); }
        }
      } else if (act === 'create') {
        for (let tries = 0; tries < 3; tries++) {
          const name = (await ask(`  Name for the company OS (Enter = ${osName}): `, 'company:os:name', '', { label: 'Name for the company repository', kind: 'text', value: osName })).trim() || osName;
          if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) { opts.names[role] = name; opts.create = true; break; }
          say(`  "${name}" is not a usable folder name (letters, digits, dot, dash and underscore).`);
        }
        if (!opts.names[role]) opts.skip.push(role);
      } else if (at) {
        opts.paths[role] = at;
        if (act === 'rename') {
          const plan = planRename(at, osName);
          if (plan.problems.length) say(`  Not renaming ${at}: ${plan.problems.join('; ')}. It is used as it is.`);
          else {
            say('  Renaming will:');
            plan.steps.forEach((t, i) => say(`    ${i + 1}. ${t}`));
            say('    It cannot reach clones on other computers, CI, or documents that mention the old name.');
            if (await yesNo('  Rename when you save?', 'company:rename', false)) opts.rename = plan;
            else say('  Not renaming. It is used as it is.');
          }
        }
      }
      const kept = opts.skip.includes(role) ? undefined : opts.paths[role];
      if (kept) warnUnreadable(kept);
      continue;
    }
    let asDefault = defaultCompanionPath(root, role, opts.singleRepo);
    const holds = { business: 'plans, prices and decisions', visuals: 'your logo and pictures', website: 'your public website' }[role];
    say(`\n  ${role.toUpperCase()}: a folder for ${holds}.`);
    const advice: Record<string, string> = {
      business: 'Best as its own repository, separate from the code: developers usually do not need access to plans, prices and decisions. A folder this account cannot read is recorded as the owner configured it and reported as such.',
      visuals: 'May share the product repository or live in its own; both work.',
      website: 'What your visitors read; its folder usually lives with the website project.',
    };
    if (advice[role]) say(`  ${advice[role]}`);
    const near = g.path ? [] : nearbyCompanions(root, role);
    const found = g.path ?? near[0] ?? null;
    if (near.length > 1) say(`  Also beside your project folder: ${near.slice(1).join(', ')}`);
    // Brand pictures usually belong to the whole company, a product's site to the product: asked only when one is made.
    let companyWide: string | undefined;
    if (company && !opts.singleRepo && !found) {
      const wide = `${company.slug}-${COMPANION_SUFFIXES[role][0]}`;
      const scope = await choose(`Is the folder for ${holds} for all of ${company.name}, or only for ${product}?`, `company:scope:${role}`, [`All of ${company.name}: ${wide}`, `Only ${product}: ${basename(asDefault)}`], role === 'visuals' ? 1 : 2);
      if (scope === '1') { companyWide = wide; asDefault = defaultCompanionPath(root, role, false, wide); }
    }
    // Somewhere else on this computer cannot be searched for, so it is asked before offering to make one.
    if (!found) {
      const at = await ask('  If you already have one, type where it is (Enter = I do not): ', `companion:${role}:where`, '', { label: `Do you already have a folder for ${holds}?`, help: 'Type where it is on this computer.', kind: 'text', skip: { value: '', label: 'I do not have one' } });
      if (at) {
        if (existsSync(resolve(o.cwd, at))) { opts.paths[role] = at; say(`  using ${resolve(o.cwd, at)}`); continue; }
        say(`  there is no folder at ${resolve(o.cwd, at)}.`);
      }
    }
    const pick = await choose(found ? `A folder for ${holds}. We found one: ${found}` : `A folder for ${holds}. You do not have one yet.`, `companion:${role}`, [
      found ? 'Use it' : `Make one: ${basename(asDefault)}`,
      'Use a different folder',
      'Make a new one and name it yourself',
      'I do not want one',
    ], found ? 1 : 4);
    if (pick === '4') opts.skip.push(role);
    else if (pick === '2') {
      const p = await ask('  Type the folder (Enter = I do not want one): ', `companion:${role}:path`, '', { label: `The folder for ${holds}`, kind: 'text', skip: { value: '', label: 'I do not want one' } });
      if (!p) opts.skip.push(role);
      else {
        opts.paths[role] = p;
        if (!existsSync(resolve(o.cwd, p))) { opts.create = true; say(`  ${resolve(o.cwd, p)} does not exist yet; it will be created.`); }
      }
    } else if (pick === '3') {
      const name = await ask(`  Name for the new folder, such as ${basename(asDefault)} (Enter = none): `, `companion:${role}:name`, '', { label: 'Name for the new folder', kind: 'text', value: basename(asDefault), skip: { value: '', label: 'I do not want one' } });
      if (name) { opts.names[role] = name; opts.create = true; } else opts.skip.push(role);
    } else if (!found) { opts.create = true; if (companyWide) opts.names[role] = companyWide; }
    else if (!g.path) opts.paths[role] = found;
    const folder = opts.skip.includes(role) ? undefined : opts.paths[role] ?? (g.path && pick === '1' ? g.path : undefined);
    if (folder) warnUnreadable(folder);
  }

  // 4 ---------------------------------------------------------------------------------------------------------------
  step(4, 'Your projects', 'The parts of your work that can be run, such as a website or a server.');
  const registered = [...(config.extraProjects ?? [])];
  const addProjects: ExtraProject[] = [];
  const listRunnable = () => discoverProjects(root, { ...config, extraProjects: [...registered, ...addProjects] })
    .filter((p) => p.kind === 'dev-run' || p.startScript || p.command || p.members?.length);
  // The folder itself holds shared commands; it counts as a project only when it is all there is.
  const roles: Record<string, 'app' | 'library'> = { ...config.projectRoles };
  const keepProjects = keeping(4);
  // A library with a start script of its own (a component explorer, say) is not what `start` should pick up.
  // A solution's programs are listed by the solution, which starts them all; each still starts by its own name.
  const projects = () => { const all = listRunnable().filter((p) => roles[p.name] !== 'library' && !p.group); const inside = all.filter((p) => p.dir !== root); return inside.length ? inside : all; };
  let defaults: string[] = [];
  const pickDefaults = async () => {
    const all = projects();
    if (!all.length) return;
    const usual = all.filter((p) => p.kind === 'dev-run').map((p) => p.name);
    // Kept: what was saved, less any project that no longer exists (said, not hidden).
    if (keepProjects) {
      defaults = (config.defaultProjects ?? []).filter((n) => all.some((p) => p.name === n));
      const gone = (config.defaultProjects ?? []).filter((n) => !defaults.includes(n));
      if (gone.length) say(`  No longer found, so left out of \`start\`: ${gone.join(', ')}`);
      return;
    }
    defaults = o.preset?.defaults ?? await pickProjects(ask, say, 'Which ones do you usually work on? Typing `start` will run these.',
      all.map((p) => p.name), 'defaults', config.defaultProjects, usual.join(', ') || 'none for now');
  };
  // Run by the person, or used by other projects: read from each manifest, and asked where it does not say. Only a
  // project that has something to start is asked about: for the rest the answer would change nothing.
  const startable = new Set(listRunnable().map((p) => p.name));
  for (const p of found.filter((x) => x.dir !== root && !roles[x.name] && startable.has(x.name))) {
    const kind = projectRole(p.dir);
    if (kind.role === 'library') { roles[p.name] = 'library'; say(`  ${p.name} is used by other projects (${kind.why}), so \`start\` leaves it out.`); }
    if (kind.role !== 'unsure' || o.yes || keepProjects) continue;
    const answer = await choose(`What is ${p.name}? It is not clear: ${kind.why}.`, `role:${p.name}`, ['Something I run', 'Code that other projects use'], 1);
    roles[p.name] = answer === '2' ? 'library' : 'app';
  }
  if (projects().length) {
    say('\n  We found these. All of them are added; you can run any of them by name.');
    for (const p of projects()) say(`    ${p.name.padEnd(Math.min(32, Math.max(...projects().map((x) => x.name.length))))}  ${relative(root, p.dir) || '.'}  ·  ${howItStarts(p)}`);
  }
  // Found, but with nothing that starts on its own: said, so a database or a library is not mistaken for a miss.
  const idle = found.filter((p) => p.dir !== root && !startable.has(p.name) && !p.group);
  if (idle.length) say(`  Also found, with nothing to start on its own: ${idle.map((p) => `${p.name} (${isDatabaseFolder(p.dir) ? 'database' : roles[p.name] === 'library' || projectRole(p.dir).role === 'library' ? 'used by other projects' : 'its scripts run with: run ' + p.name + '/<script>'})`).join(', ')}.`);
  if (!idle.length && !projects().length) say(`\n  We found nothing to run in ${root}. That is fine; you can add one now or later.`);
  await pickDefaults();
  // Asked whether or not one was found: a folder without a script of its own is added this way.
  while (!o.yes && !keepProjects && await yesNo(addProjects.length || listRunnable().length ? 'Is a project missing from that list? Add it now?' : 'Add a project now?', 'add-project', false)) {
    const project = await askProject(ask, say, root, o.cwd, [...registered, ...addProjects]);
    if (project) { addProjects.push(project); await pickDefaults(); }
  }
  opts.projects = addProjects;
  const names = projects().map((p) => p.name);
  if (!names.length) say('  None yet. Add one any time with: onecrew projects add <name> --dir <folder> --command "<start command>"');
  if (defaults.length) opts.defaults = defaults;

  // 5 ---------------------------------------------------------------------------------------------------------------
  step(5, 'Start automatically', 'Some projects can start on their own, so you do not have to.');
  if (!names.length) say('  Skipped: there is nothing to run yet.');
  const keepAuto = keeping(5);
  const auto = keepAuto ? (config.autoStart ?? []).filter((n) => names.includes(n)) : await pickProjects(ask, say, 'Which should start on their own?', names, 'autostart', config.autoStart, 'none');
  const extra: Partial<Config> = { autoStart: auto, ...(Object.keys(roles).length ? { projectRoles: roles } : {}) };
  if (keepAuto) { if (config.autoStartOnOpen !== undefined) extra.autoStartOnOpen = config.autoStartOnOpen; }
  else if (auto.length) {
    extra.autoStartOnOpen = await yesNo('Start them every time you open OneCrew OS?', 'autostart-on-open', true);
    if (auto.some((n) => found.find((p) => p.name === n)?.kind === 'dev-run')) say('  A project may ask a question the first time, such as which phone to use. Your answer is remembered.');
  }

  // 6 ---------------------------------------------------------------------------------------------------------------
  step(6, 'Testing and the live screen', 'Two small choices. What is suggested is fine for both.');
  if (keeping(6)) {
    if (config.checkCommand) opts.checkCommand = config.checkCommand;
    extra.autoDash = config.autoDash ?? true;
  } else {
    say('\n  FIRST: one command that tests your whole project folder.');
    say(`  When you type \`check\`, it runs in ${root}`);
    say('  It is not for a single project: for that, type `test <project name>` later.');
    const looksLikeCheck = /^(check|ci|verify|validate)$/i;
    const offered = [...new Map(discoverScripts(root).filter((s) => looksLikeCheck.test(s.name) || /^test(s|:all)?$/i.test(s.name)).map((s) => [s.name, s])).values()].slice(0, 6);
    const suggestion = o.preset?.checkCommand ?? config.checkCommand ?? offered.find((s) => looksLikeCheck.test(s.name))?.command ?? '';
    if (offered.length) {
      say('\n  Found in this folder:');
      offered.forEach((s, i) => say(`    ${i + 1}) ${s.name.padEnd(10)} ${s.command}`));
    } else say('\n  Examples: npm test, yarn test, python -m pytest, dotnet test. Not sure? Skip it.');
    let check = '';
    for (let tries = 0; tries < 3; tries++) {
      const typed = await ask(`  ${offered.length ? 'Type a number, or your own command' : 'Type the command'} (Enter = ${suggestion || 'skip'}) `, 'check', suggestion, { label: 'Which command tests the whole project?', help: offered.length ? `Found here: ${offered.map((s) => s.command).join(', ')}.` : 'Such as npm test, python -m pytest or dotnet test.', kind: 'text', ...(suggestion ? { value: suggestion } : {}), skip: { value: 'skip', label: 'Skip it' } });
      if (!/^\d+$/.test(typed)) { check = /^(none|skip)$/i.test(typed) ? '' : typed; break; }
      const picked = offered[Number(typed) - 1];
      if (picked) { check = picked.command; break; }
      say(`  "${typed}" is not one of the choices.`);
    }
    if (check) opts.checkCommand = check;
    say('\n  SECOND: a screen that shows your running projects and their messages.');
    extra.autoDash = await yesNo('  After projects start, show a live screen of what they are doing?', 'dash', config.autoDash ?? true);
  }

  // 7 ---------------------------------------------------------------------------------------------------------------
  step(7, 'Your AI assistants', 'The AIs that help you write code. Each uses your own account.\nOneCrew OS never sees your password.');
  const agents = await probes.agents();
  // Which assistants already have an account signed in on this computer: those are said, never signed in again.
  // Looked up once per run: going back over the questions does not ask every program again.
  const already = probes.signIns;
  if (!already.size) await Promise.all(ACCOUNT_AGENTS.map(async (p) => {
    const path = agents.find((x) => x.id === p.id)?.path ?? null;
    already.set(p.id, path ? await probes.signedIn(p.id, path).catch(() => false) : false);
  }));
  const labels = ACCOUNT_AGENTS.map((p) => {
    const d = agents.find((x) => x.id === p.id);
    return `${p.name}${d?.path ? ` - installed${d.version ? ` ${d.version}` : ''}${already.get(p.id) ? ', signed in' : ''}` : ' - not installed yet'}`;
  });
  const signedInHere = ACCOUNT_AGENTS.filter((p) => already.get(p.id));
  if (signedInHere.length) say(`\n  Already signed in on this computer: ${signedInHere.map((p) => p.name).join(', ')}.`);
  const firstSignedIn = ACCOUNT_AGENTS.findIndex((p) => already.get(p.id));
  const firstFound = firstSignedIn >= 0 ? firstSignedIn : ACCOUNT_AGENTS.findIndex((p) => agents.find((d) => d.id === p.id)?.path);
  const keepAgent = keeping(7);
  const pickedLabels = keepAgent ? [] : await pickProjects(ask, say, 'Which do you use? Add others any time: onecrew agent use <name>', labels, 'agent-provider', firstFound >= 0 ? [labels[firstFound]!] : [], 'none for now');
  const chosen = pickedLabels.map((l) => ACCOUNT_AGENTS[labels.indexOf(l)]).filter((p): p is (typeof ACCOUNT_AGENTS)[number] => !!p);
  // The assistant verdict at the end of this step says where each one stands, honestly.
  const states: { name: string; line: string }[] = [];
  const useHere: AgentProviderId[] = [];
  for (const p of chosen) {
    let path = agents.find((d) => d.id === p.id)?.path ?? null;
    if (!path) {
      say(`\n  ${p.name} is not installed yet.`);
      // The unattended mode never installs on its own: it says the step instead, so nothing starts that was not asked for.
      path = !o.yes ? await (io.ensure ?? ensureInstalled)(p, (l) => say(`  ${l}`)) : null;
      if (path) say(`  ${p.name} is installed.`);
      else say(`  ${p.name} could not be installed from here. Install it yourself (${p.install ?? p.command}, or see ${p.docs}), then: onecrew agent use ${p.id}`);
    }
    const signedInNow = !!already.get(p.id);
    // A signed-in account suggests a subscription, a key variable an API key; otherwise the answer waits.
    const keySet = p.keyEnv.some((k) => !!process.env[k]);
    const auth = await choose(`How do you pay for ${p.name}?`, `agent:${p.id}`, [
      `A subscription. I sign in with my account${signedInNow ? ' (already signed in here)' : ''}`,
      `An API key, kept in the ${p.keyEnv[0]} setting of this computer${keySet ? ' (it is set)' : ''}`,
      'Not sure yet, ask me later',
    ], signedInNow ? 1 : keySet ? 2 : 3);
    const kind = auth === '1' ? 'cli' : auth === '2' ? 'apikey' : 'later';
    if (p === chosen[0]) extra.agent = { provider: p.id, auth: kind };
    if (kind === 'cli') {
      if (!path) states.push({ name: p.name, line: 'not installed, so nothing to sign in to yet' });
      else if (signedInNow || await probes.signedIn(p.id, path).catch(() => false)) {
        say(`  ${p.name} is already signed in on this computer, so there is nothing to sign in to. To use another account later: onecrew account login ${p.id}`);
        states.push({ name: p.name, line: 'already signed in - ready to work' });
      } else if (!o.yes && await yesNo(`Sign in to ${p.name} now? (its own screen opens, then you come back here)`, `signin:${p.id}`, true)) {
        // Going back over this step repeats the answer; the sign-in screen opens again only when the question is asked again.
        if (!askedNow && probes.signInsTried.has(p.id)) states.push({ name: p.name, line: `not signed in yet; run: onecrew account login ${p.id}` });
        else {
          probes.signInsTried.add(p.id);
          const bin = PROVIDER_BIN[p.id]!;
          const how = await probes.signInCommand(p.id, path);
          say(`  Opening ${[bin, ...how.args].join(' ')}. ${how.hint} OneCrew OS sees none of your sign-in details.`);
          say('  If it closes or fails, setup carries on from here.');
          let code: number;
          try { code = await (io.handOver ?? (<T>(body: () => Promise<T>) => body()))(() => (io.spawnInteractive ?? interactive)(bin, how.args, process.env as Record<string, string>)); }
          catch { code = 127; }
          // The sign-in screen's exit code says only that it closed; whether a sign-in is there is looked up again.
          if (await probes.signedIn(p.id, path).catch(() => false)) {
            say(`  ${p.name} is signed in.`);
            already.set(p.id, true);
            states.push({ name: p.name, line: 'signed in - ready to work' });
          } else {
            say(`  No ${p.name} sign-in was found${code ? ` (its screen ended with code ${code})` : ''}. Setup carries on; sign in later with: onecrew account login ${p.id}`);
            states.push({ name: p.name, line: `not signed in yet; run: onecrew account login ${p.id}` });
          }
        }
      } else states.push({ name: p.name, line: `sign-in skipped; run: onecrew account login ${p.id} when you are ready` });
    } else if (kind === 'apikey') states.push({ name: p.name, line: `reads your key from $${p.keyEnv[0]} when it runs; no sign-in step` });
    else states.push({ name: p.name, line: path ? 'installed; the account question is answered later (onecrew agent use)' : 'not installed' });
  }
  // The unattended mode picks nothing for the person, so it takes no sign-in into use either.
  if (!o.yes) useHere.push(...chosen.filter((p) => already.get(p.id)).map((p) => p.id));
  if (keepAgent && config.agent) extra.agent = config.agent;
  else if (!chosen.length) {
    say('  No assistant chosen. Add one any time: onecrew agent use <name>, or onecrew account add <id> --provider <provider>');
    extra.agent = { provider: 'claude', auth: 'later' };
  }
  if (states.length) {
    say('\n  Where each assistant stands:');
    for (const s of states) say(`    ${s.name.padEnd(14)} ${s.line}`);
    if (states.every((s) => /ready to work|key/.test(s.line))) say('  Ready to work: onecrew next');
  }

  // Local models are a fact, not a question: an Ollama server needs no account and no key, so nothing is asked here.
  // The detection is injected, so a test can say what the screen shows.
  const ollama = await probes.ollama();
  if (ollama) say(`  Local models: an Ollama server is running on ${ollama.host} with ${ollama.models.length} model${ollama.models.length === 1 ? '' : 's'}. It needs no sign-in and no key; onecrew lists them with: onecrew agent`);
  else say(`  Local models, with no account and no key, come from Ollama if you want them: ${OLLAMA_INSTALL}`);

  // Each assistant that can be given a model answers for itself; nothing is saved before the last step.
  const presets: { provider: Provider; preset: string }[] = [];
  for (const p of chosen.filter((c) => (ROUTE_PROVIDERS as readonly string[]).includes(c.id))) {
    const names = Object.keys(MODEL_PRESETS);
    const plain: Record<string, string> = { balanced: 'good quality at a sensible cost (recommended)', quality: 'best results, uses up your limit faster', saver: 'cheapest, makes your limit last longer' };
    const pick = await choose(`Should ${p.name} favour quality or cost?`, `models-${p.id}`, [...names.map((n) => `${n.padEnd(11)} ${plain[n] ?? MODEL_PRESETS[n]!.what}`), `${'automatic'.padEnd(11)} leave it as it is`], names.length + 1, names);
    const preset = names[Number(pick) - 1] ?? names.find((n) => n === pick.toLowerCase());
    if (preset) presets.push({ provider: p.id as Provider, preset });
  }
  if (presets.length > 1) say(`  Work goes to ${presets.map((x) => chosen.find((c) => c.id === x.provider)!.name).join(', then ')}: the first one with room. Change the order any time: onecrew models prefer`);
  // OpenCode's free models carry on when every paid account is at its limit; which of them may is the person's to say.
  let freeFilter: FreeFilter | undefined;
  if (chosen.length && (new AgentOpsStore().accounts().some((a) => a.provider === 'opencode') || await probes.openCode())) {
    const before = new AgentOpsStore().settings().freeModels?.filter ?? DEFAULT_FILTER;
    const pick = await choose('When your paid accounts are at their limit, which free models may take over?', 'free-models', ['only models hosted in the EU or the US that you trust (recommended)', 'any free model, wherever it is hosted'], before === 'all' ? 2 : 1, ['eu-us', 'all']);
    freeFilter = pick === '2' || pick.toLowerCase() === 'all' ? 'all' : 'eu-us';
    say(freeFilter === 'all' ? '  Each free model shows where it is hosted, or that this is unknown.' : '  Name the ones you trust with: onecrew usage free-models --trust');
  }

  // 8 ---------------------------------------------------------------------------------------------------------------
  step(8, 'Rules for your AI assistant', 'Written rules that keep the AI careful. They are ordinary files you can edit,\nand a file you changed is never overwritten.');
  const keepRules = keeping(8);
  const kit = keepRules ? undefined : await standardsStep(ask, yesNo, choose, say, root, o, kitProjects(root, found));

  // 9 --------------------------------------------------------------------------------------------------------------
  step(9, 'Shared to-do list', 'One list that you and the AI both use, so nobody loses track of what is next.');
  let moving: string[] = [];
  if (keepRules) say('  Kept as it is, with the rules above.');
  else if (!kit || !kit.options.packs.includes('continuity')) say('  Skipped: the to-do list is not part of what you chose.');
  else {
    const current = kit.options.workDir;
    const theirs = existsSync(join(root, current)) && readdirSync(join(root, current)).filter((f) => !ONECREW_WORK_FILES.has(f.toLowerCase()));
    if (theirs && theirs.length) say(`  ${current}/ already has ${theirs.length} file(s) of yours (${theirs.slice(0, 3).join(', ')}). onecrew writes only queue.json, journal.jsonl, next.md, handoff.md, handoff.json and items/ there.`);
    const dir = await ask(`  Folder to keep the list in (Enter = ${current}) `, 'work-dir', current, { label: 'Which folder should the to-do list be in?', kind: 'text', value: current });
    kit.options.workDir = dir.replace(/[\\/]+$/, '') || '.todo';
    say(`\n  Tasks are written in ${kit.options.workDir}/tasks.md, one "- [ ] task" to a line. That is the only list.`);
    kit.options.work = { ...kit.options.work, source: 'manual', oneList: true };
    delete kit.options.work.push;
    const onGithub = !o.yes && /github\.com/.test(gitRemote(root));
    say('\n  Yes: tasks and GitHub issues are matched when you run onecrew work sync.\n  No: the list stays on this computer and GitHub is never touched.');
    if (await yesNo('  Keep these tasks in step with your GitHub issues?', 'work-github', onGithub)) {
      const mode = await choose('When you write a new task, should it become a GitHub issue?', 'work-issues', [
        'Ask me each time (recommended)',
        'Yes, automatically',
        'No, keep it on this computer',
      ], 1);
      kit.options.work = { ...kit.options.work, source: 'github', push: true, newIssues: mode === '2' ? 'auto' : mode === '3' ? 'never' : 'ask' };
      say('  Nothing is sent now. After setup, type onecrew work sync: it asks before writing to GitHub.');
    }
    const elsewhere = findTaskLists(root, kit.options.workDir);
    if (elsewhere.length) {
      say('\n  We found task lists in other places:');
      for (const f of elsewhere) say(`    ${f.path.padEnd(36)} ${f.count} task${f.count === 1 ? '' : 's'}`);
      if (await yesNo(`  Move those tasks into ${kit.options.workDir}/tasks.md?`, 'work-move', false)) moving = elsewhere.map((f) => f.path);
    }
  }

  // 10 --------------------------------------------------------------------------------------------------------------
  step(10, 'Company OS', 'Your people, your GitHub team, shared documents and Google Drive.\nSkip it if you work alone; run it any time with onecrew company setup.');
  // Where company records live. Deciding later is the default, so nothing is written unless a person picks.
  const savedPlan = readPlan(root);
  let storage: StorageMode | undefined;
  if (savedPlan) say(`\n  Company records: kept by the plan for ${savedPlan.mode === 'team' ? 'a team' : 'one person'}. Change it with onecrew storage plan.`);
  else {
    say('\n  Company records (people, leave, approvals, decisions) need a home. One person can keep them on this computer;\n  a team needs GitHub and a shared database. You can decide later with onecrew storage plan.');
    const who = await choose('Who will use this installation?', 'storage-plan', ['Decide later', 'Just me', 'A team'], 1);
    storage = who === '2' ? 'solo' : who === '3' ? 'team' : undefined;
  }
  // The parts write as they go and read GitHub, so they run after the save, each saved when done.
  say('\n  It asks about you, your team on GitHub, your departments, shared documents, sign-in and Drive.');
  say('  Yes: it runs right after your choices are saved; each part can be skipped.\n  Later: nothing is asked now. Run it any time with: onecrew company setup');
  const companyNow = !o.yes && (await choose('Set up Company OS?', 'company-os', ['Later', 'Yes, after saving'], storage === 'team' ? 2 : 1)) === '2';

  // 11 --------------------------------------------------------------------------------------------------------------
  step(11, 'Check and save', 'Nothing has been written yet. Look over your choices.');
  const where = workspacePaths(root).config;
  const review: { step?: number; label: string; value: string }[] = [];
  const row = (n: number, label: string, value: string, first = true): void => { review.push({ ...(first ? { step: n } : {}), label, value }); say(`  ${(first ? `[${n}]` : '').padEnd(n > 9 ? 4 : 3)} ${label.padEnd(n > 9 ? 15 : 16)} ${value}`); };
  say('');
  row(2, 'project folder', root);
  row(2, 'settings saved', where, false);
  if (company) {
    row(3, 'company', `${company.name} (${company.owner})`);
    row(3, 'product', `${product}${opts.otherProducts?.length ? `; also ${opts.otherProducts.map((x) => x.name).join(', ')}` : ''}`);
  }
  for (const role of COMPANION_ROLES) {
    const p = opts.paths[role];
    const named = opts.names[role] ? defaultCompanionPath(root, role, opts.singleRepo, opts.names[role]) : undefined;
    const g = guessCompanion(root, role);
    const shown = opts.skip.includes(role) ? 'none' : p ? resolve(o.cwd, p) : named ?? g.path ?? `${defaultCompanionPath(root, role, opts.singleRepo)} (will be created)`;
    row(3, `${role} folder`, role === 'business' && opts.rename ? `${shown}, renamed to ${opts.rename.to} when you save` : shown);
  }
  row(4, '`start` runs', `${opts.defaults?.join(', ') || listRunnable().filter((p) => p.kind === 'dev-run').map((p) => p.name).join(', ') || 'only what you name'}`);
  row(5, 'starts itself', `${auto.join(', ') || 'none'}${auto.length && extra.autoStartOnOpen === false ? ' (only with onecrew up)' : ''}`);
  row(6, 'test command', `${opts.checkCommand ?? 'not set'}`);
  row(6, 'live screen', `${extra.autoDash ? 'shown after start' : 'only when you ask'}`);
  row(7, 'AI assistant', `${describeSetting(extra.agent)}`);
  row(8, 'AI rules', `${kit ? kit.options.preset : keepRules ? 'kept as they are' : 'none'}`);
  if (kit) for (const a of ACTIONS) {
    const parts = PACKS.filter((p) => kit.actions[p.id] === a.id).map((p) => p.title);
    if (parts.length) row(8, a.title, parts.join(', '), false);
  }
  for (const [i, c] of (kit ? checkCommands(root, kit.options) : []).entries()) row(8, i ? '' : 'checks may run', c, !i);
  if (kit?.options.packs.includes('continuity')) row(9, 'to-do list', `${kit.options.workDir}/tasks.md${kit.options.work.push ? `, matched with GitHub (new tasks: ${kit.options.work.newIssues})` : ', on this computer'}${moving.length ? `; ${moving.length} list(s) to move in` : ''}`);
  for (const x of presets) row(7, 'quality or cost', `${chosen.find((c) => c.id === x.provider)?.name ?? x.provider}: ${x.preset} (for all your projects)`);
  row(10, 'company records', `${savedPlan ? `kept as before (${savedPlan.mode === 'team' ? 'team' : 'one person'})` : storage === 'team' ? 'a team: GitHub and PostgreSQL' : storage === 'solo' ? 'one person: local files and SQLite' : 'decide later'}`);
  row(10, 'Company OS', `${companyNow ? 'set up right after saving' : 'later, with onecrew company setup'}`);
  for (;;) {
    const answer = (await ask('Press Enter to save. To change something, type its [number]. n = cancel: ', 'confirm', '', { label: 'Is this right?', kind: 'choice', value: '', review, options: [{ value: '', label: 'Save' }, { value: 'n', label: 'Do not save' }] })).toLowerCase();
    const redo = Number(answer);
    memory.delete(`confirm#${(seen.get('confirm') ?? 1) - 1}`);
    // Naming a step here changes it, even one that was kept.
    if (Number.isInteger(redo) && redo >= 2 && redo < EVERY) { probes.unlocked.add(redo); if (redo === 8 || redo === 9) { probes.unlocked.add(8); probes.unlocked.add(9); } throw new Revisit((_id, at) => at === redo); }
    if (answer === '' || /^(y|yes|save)$/.test(answer)) break;
    if (/^(n|no|cancel)$/.test(answer)) { say(`Nothing was saved. Run onecrew setup again whenever you like.${probes.keeping ? ' Your answers are kept, so you can go on from here or start over.' : ''}`); return null; }
    say(`  Press Enter to save, type a number from 2 to ${EVERY - 1}, or n.`);
  }

  const result = initWorkspace({ ...opts, extra });
  if (result.rename) {
    for (const d of result.rename.done) say(`  done: ${d}`);
    if (result.rename.failed) say(`  RENAME FAILED: ${result.rename.failed}`);
    else for (const r of result.rename.remaining) say(`  still yours to do: ${r}`);
  }
  if (result.productFiles.length) say(`  company OS: ${result.productFiles.length} file(s) written for the product folders under products/`);
  // The assistants picked in step 7, whose sign-in is already here, become accounts: picking one is choosing to use it.
  for (const id of useHere) addAccount(id, undefined, undefined, true);
  if (freeFilter) { const ops = new AgentOpsStore(); const s = ops.settings(); ops.saveSettings({ ...s, freeModels: { trusted: s.freeModels?.trusted ?? [], filter: freeFilter } }); }
  if (presets.length) savePersonalPolicy(join(dataHome(), 'agentops'), presetPolicy(presets));
  if (storage) saveStoragePlan(root, storage, say);
  // The saved record says what a workspace holds, including what this account cannot read: named, never hidden.
  for (const c of result.companions) {
    if (!c.path || !existsSync(c.path)) continue;
    let canRead = true;
    try { accessSync(c.path, constants.R_OK); } catch { canRead = false; }
    if (!canRead) say(`  ${c.role}: ${c.path} is not readable from this account. It is recorded as the owner configured it; a tool that needs it says so rather than pretend.`);
  }

  say(o.yes ? '\nSaved.' : '\nSaved. A few optional extras follow; press Enter to skip any of them.');
  const later = async (q: string, key: string, fallback = ''): Promise<string> => {
    for (;;) {
      const a = (await io.ask(q, key)).trim();
      if (!/^(back|<)$/i.test(a)) return a || fallback;
      say('  Your choices are saved, so there is no going back here. To change them, run onecrew setup again.');
    }
  };
  const renames = found.length ? await later('Rename a project? Type old=new, such as web=site (Enter = keep the names) ', 'rename') : '';
  for (const pair of renames.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [from, to] = pair.split('=').map((x) => x.trim());
    try {
      for (const line of (await projectsCommand(['rename', from ?? '', to ?? ''], root, o.cwd)).lines) say(`  ${line}`);
    } catch (err) {
      say(`  ${(err as Error).message}   Rename later with: onecrew projects rename <name> <new name>`);
    }
  }

  const visuals = result.companions.find((c) => c.role === 'visuals')?.path;
  // Empty means nothing but what `init` itself puts there: a folder with work in it is never called empty.
  if (visuals && existsSync(visuals) && readdirSync(visuals).every((f) => f === 'README.md' || f.startsWith('.'))) {
    say('\nYour visuals folder is empty. We can make a starter logo, icons and colours for you.');
    if (!o.yes && /^y(es)?$/i.test(await later('Make them now? (y/n, Enter = no) ', 'assets'))) {
      const brandName = await later(`Name to put on them (Enter = ${basename(root)}) `, 'assets-name', basename(root));
      const line = await later('One line saying what you do (Enter = skip) ', 'assets-tagline');
      const color = await later('Main colour as a code such as #0e7490 (Enter = that one) ', 'assets-color', '#0e7490');
      const symbols = Object.keys(SYMBOLS);
      say(Object.entries(SYMBOLS).map(([id, what], i) => `    ${i + 1}) ${id.padEnd(9)} ${what}`).join('\n'));
      const picked = symbols[Number(await later(`What should the logo show? (Enter = ${symbols.indexOf('initials') + 1}) `, 'assets-symbol', String(symbols.indexOf('initials') + 1))) - 1] ?? 'initials';
      try {
        await assetsCommand(root, ['init', '--name', brandName, '--color', color, ...(line ? ['--tagline', line] : []), '--symbol', picked, '--visuals', visuals], say);
      } catch (err) { say(`  ${(err as Error).message}`); }
    }
  }
  if (kit) {
    const r = installStandards(root, kit.options, { actions: kit.actions, projects: kitProjects(root, found) });
    allowChecks(root, kit.options);
    const mine = r.adopted.length + r.left.length;
    say(`\nAI rules added: ${r.written.length} new files${r.updated.length ? `, ${r.updated.length} updated` : ''}.${mine ? ` ${mine} of your own kept as they were.` : ''}`);
    for (const n of r.notes) say(`  ${n}`);
    if (kit.options.work.oneList) {
      if (moving.length) say(`  ${moveTaskLists(root, kit.options.workDir, moving)} task(s) moved into ${kit.options.workDir}/tasks.md`);
      syncTasksFile(storeFor(root, kit.options), { session: currentSession(root), agent: 'human' });
    }
  }

  // First business product, once the business companion exists.
  const biz = result.companions.find((c) => c.role === 'business')?.path;
  if (biz && existsSync(biz)) {
    const layoutB = bizLayout(biz);
    if (!listProducts(layoutB, new Date(), 90).length) {
      say('\nYour business folder is empty. We can start a page for your first product: plans, prices and decisions.');
      const slug = await later('Short name of the product, such as my-app (Enter = skip) ', 'first-product');
      if (slug) {
        const nm = await later('Full name of the product (Enter = same) ', 'first-product-name');
        const owner = await later('Who is responsible, such as CEO (Enter = fill in later) ', 'first-product-owner');
        try {
          scaffoldProduct(layoutB, slug, { ...(nm ? { name: nm } : {}), ...(owner ? { owner } : {}), today: new Date() });
          say(`  created ${slug}. Fill it in with: biz new decision ${slug} "<title>"   and keep it honest with: biz check`);
        } catch (err) { say(`  ${(err as Error).message}`); }
      }
    }
  }
  // Visibility for search and AI readers on the website. A site that already has it is checked, not set up again;
  // only what is missing is offered, and nothing that exists is replaced.
  const web = result.companions.find((c) => c.role === 'website')?.path;
  if (web && existsSync(web) && !o.yes) {
    const site = inspectSite(web);
    say(`\nWebsite folder: ${web}`);
    let offer = true;
    if (!site.has.length) {
      say('  It can be made easy for search engines and AI tools to read and name: robots.txt, llms.txt, your company and\n  product facts with structured data, and a form script that records where visitors came from. Nothing is replaced.');
    } else {
      say(`  It already has: ${site.has.join(', ')}. Nothing there is replaced.`);
      if (/^(|y|yes)$/i.test(await later('  Check what is there and list what to improve? (y/n, Enter = yes) ', 'site-check'))) {
        if (site.built && site.origin) {
          const problems = checkVisibility(site.built, site.origin);
          if (problems.length) { say(`  ${problems.length} thing(s) to improve in ${site.built}:`); for (const p of problems.slice(0, 15)) say(`    - ${p}`); say('  .docs/features/site-visibility.md says how to fix each. Run the check again any time: onecrew site check ' + site.built + ' --origin ' + site.origin); }
          else say(`  Nothing to improve in ${site.built}: the visibility check passed for ${site.origin}.`);
        } else say(`  To check it, ${site.built ? 'its public address is needed' : 'build the site first'}, then run: onecrew site check <built folder> --origin <https://your-address>`);
      }
      offer = site.missing.length > 0;
      if (offer) say(`  Not there yet: ${site.missing.join(', ')}.`);
    }
    if (offer && /^y(es)?$/i.test(await later(site.has.length ? '  Add only what is missing? (y/n, Enter = no) ' : 'Add visibility for this site? (y/n, Enter = no) ', 'site-visibility'))) {
      const origin = await later(`  Its public address, such as https://example.com (Enter = ${site.origin ?? 'skip'}) `, 'site-origin', site.origin ?? '');
      if (origin) {
        const known = site.facts?.company?.name && site.facts.product?.name && site.facts.product.summary;
        if (known) say(`  Using the company and product facts already saved in ${join(site.staticDir, 'entity.json')}.`);
        const company = known ? site.facts!.company!.name : await later(`  Company name (Enter = ${basename(root)}) `, 'site-company', basename(root));
        const product = known ? site.facts!.product!.name : await later(`  Product name (Enter = ${company}) `, 'site-product', company);
        const summary = known ? site.facts!.product!.summary : await later('  One line saying what it is (Enter = skip) ', 'site-summary');
        const train = site.facts?.training ? (site.facts.training === 'allow' ? 'y' : 'n') : await later('  May AI companies train their models on the site? (y/n, Enter = no) ', 'site-training');
        if (!summary) say('  Skipped: the summary is what llms.txt and the structured data say about it. Add it later with onecrew site scaffold.');
        else try {
          scaffoldOut(site.staticDir, { origin, training: /^y(es)?$/i.test(train) ? 'allow' : 'disallow', company: { name: company }, product: { name: product, summary } }, site.built, true, (t) => say(`  ${t}`), [...site.has, ...(site.has.includes('structured data (JSON-LD)') ? ['visibility-head.html'] : [])]);
          say(`  Check it after a build with: onecrew site check <built-folder> --origin ${origin}`);
        } catch (err) { say(`  ${(err as Error).message}`); }
      }
    }
  }
  // The project board: offered when the repository is on GitHub and has no mapping yet. It maps each state onto a
  // status the project already has, or makes a new project from a template. Written only on a yes.
  let boardSaved = false;
  if (!o.yes && /github\.com/.test(gitRemote(root)) && !existsSync(join(root, BOARD_FILE))) {
    say('\nonecrew can move your GitHub project board as pull requests open, checks fail and reviews approve. It needs the\n  project, and which of its statuses each state of the work moves to. On a project you have, it never creates or renames a status.');
    say(`  No project yet? Type a template and it makes one: ${TEMPLATES.map((t) => t.id).join(', ')}.`);
    const ref = await later('  The project, as owner/number such as my-org/7, or a template (Enter = skip the board for now) ', 'board-project');
    const owner = /github\.com[/:]([\w.-]+)\//.exec(gitRemote(root))?.[1];
    if (owner && TEMPLATES.some((t) => t.id === ref)) {
      const make = (...more: string[]) => boardCommand(['create', ref, '--owner', owner, '--title', basename(root), ...more], root, { gh: io.gh ?? ghCli });
      for (const l of make().lines.filter((x) => !/--yes to make/.test(x))) say(`  ${l}`);
      if (/^y(es)?$/i.test(await later('  Make this project on GitHub? (y/n, Enter = no) ', 'board-make'))) {
        const made = make('--yes');
        boardSaved = made.changed === true && existsSync(join(root, BOARD_FILE));
        for (const l of made.lines) say(`  ${l}`);
      }
    } else if (ref) {
      const gh = io.gh ?? ghCli;
      const shown = boardCommand(['map', '--auto', '--project', ref], root, { gh });
      for (const l of shown.lines.filter((x) => !/--yes to write/.test(x))) say(`  ${l}`);
      if (shown.code !== 0 || !shown.lines.some((l) => /--yes to write/.test(l))) {
        say(`  Nothing was saved. Set the board up later with: onecrew board map --auto --project ${ref}`);
      } else {
        say('  A state with no status is skipped. To use it, add the status to the project on GitHub, then: onecrew board map <state> <status>');
        if (/^y(es)?$/i.test(await later('  Save this mapping? (y/n, Enter = no) ', 'board-save'))) {
          const saved = boardCommand(['map', '--auto', '--project', ref, '--yes'], root, { gh });
          boardSaved = saved.code === 0 && saved.changed === true;
          say(boardSaved ? `  Saved ${BOARD_FILE}. Change it with onecrew board map, and check the rest with onecrew board doctor.` : saved.lines.map((l) => `  ${l}`).join('\n'));
        }
      }
    }
  }
  // Company OS writes part by part, so it comes after everything above is saved; leaving it keeps what is done.
  if (companyNow) {
    try { await runCompanySetup({ say, ask: (q, key, form) => io.ask(q, key, form), ...(io.show ? { show: io.show } : {}), ...io.company }, { root, yes: false }); } catch (e) {
      if (!(e instanceof Cancelled)) throw e;
      say('\nLeft Company OS. Your setup is saved, and the parts already done are kept: onecrew company setup carries on.');
      return result;
    }
  }
  const records = recordsState(root);
  if (records.left.length || records.database) { say(''); for (const l of recordsLines(records)) say(`  ${l}`); }
  say('\nDone. Next, type one of these:');
  say('  onecrew                 open OneCrew OS' + (auto.length ? ` (${auto.join(', ')} start on their own)` : ''));
  say('  onecrew scripts         see everything your projects can run');
  if (biz) say('  onecrew biz             see your business notes');
  if (kit) say('  onecrew next            see what to do next');
  if (boardSaved) say('  onecrew board doctor    check the board can be moved');
  if (!companyNow) say('  onecrew company setup   set up Company OS: people, GitHub, knowledge repositories, Drive');
  say('  onecrew setup           change any of this');
  say('  onecrew uninstall       remove OneCrew OS from this project');
  return result;
}

const kitProjects = (root: string, found: readonly { name: string; dir: string }[]): { name: string; dir: string }[] =>
  found.map((p) => ({ name: p.name, dir: relative(root, p.dir).split(sep).join('/') || '.' }));

const gitRemote = (root: string): string => { try { return execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };

const ONECREW_WORK_FILES = new Set(['tasks.md', 'queue.json', 'journal.jsonl', 'next.md', 'next.onecrew.md', 'handoff.md', 'handoff.onecrew.md', 'handoff.json', 'items', '.lock', '.gitattributes']);

type Ask = (q: string, key: string, fallback?: string, form?: SetupForm) => Promise<string>;
type YesNo = (q: string, key: string, def: boolean) => Promise<boolean>;
type Choose = (question: string, key: string, options: string[], def: number, names?: string[]) => Promise<string>;

/** Step 8: which parts of the kit, and what to do about each part the repository already has. Writes nothing. */
async function standardsStep(ask: Ask, yesNo: YesNo, choose: Choose, say: (t: string) => void, root: string, o: SetupOptions, projects: { name: string; dir: string }[]):
  Promise<{ options: StandardsOptions; actions: Partial<Record<PackId, Action>> } | null> {
  const existing = loadOptions(root);
  if (existing) say(`\n  You already have the "${existing.preset}" rules here.`);
  if (!existsSync(join(root, '.git'))) say('  This folder does not use git yet. The rules work, but checks on commits need it.');
  const presets = Object.entries(PRESETS) as [Exclude<Preset, 'custom'>, (typeof PRESETS)['standard']][];
  const flag = o.preset?.standards;
  const def = flag ? (flag === 'skip' ? presets.length + 2 : presets.findIndex(([id]) => id === flag) + 1)
    : existing ? presets.length + 3 : o.yes ? presets.length + 2 : 2;
  if (o.yes && !flag && !existing) say('  --yes leaves the kit out, because it writes files into your repository; pass --standards standard to include it.');
  const pick = await choose('How strict should it be?', 'standards', [
    ...presets.map(([, p]) => `${p.title.padEnd(24)} ${p.summary}`),
    'Let me choose each part',
    `No rules${existing ? '' : ' (you can add them later)'}`,
    ...(existing ? ['Keep what I have now'] : []),
  ], def);
  const n = Number(pick);
  if (n === presets.length + 2 || (!Number.isInteger(n) || n < 1 || n > presets.length + 3)) { if (n !== presets.length + 2) say('  not a choice; the kit is left out.'); return null; }
  let options: StandardsOptions;
  if (n === presets.length + 3 && existing) options = { ...existing };
  else if (n <= presets.length) {
    const preset = (presets[n - 1] as [Exclude<Preset, 'custom'>, unknown])[0];
    options = applyPreset(existing ?? defaultOptions(root.split(/[\\/]/).pop() || 'project', preset), preset);
  } else {
    const base = existing ?? defaultOptions(root.split(/[\\/]/).pop() || 'project', 'standard');
    const packs: PackId[] = [];
    for (const p of PACKS) if (await yesNo(`\n  ${p.title}\n  ${p.gives}\n  Add this?`, `pack:${p.id}`, base.packs.includes(p.id))) packs.push(p.id);
    options = { ...base, preset: 'custom', packs };
  }
  options.agents = await askAgents(ask, say, options.agents);
  say('\n  AI tools often sign their work ("Generated with ...").\n  Yes: a commit message that carries such a signature is refused until it is removed.\n  No: signatures are left alone.');
  options.forbidAgentSignatures = await yesNo('  Refuse commit messages that an AI tool signed?', 'signatures', options.forbidAgentSignatures);
  const suggested = checkSteps(root);
  if (!options.steps.fast.length && !options.steps.full.length && (suggested.fast.length || suggested.full.length)) {
    say(`\n  Your project folder has these checks: ${[...new Set([...suggested.fast, ...suggested.full].map((s) => s.id))].join(', ')}`);
    say('  Yes: they run whenever the AI\'s work is checked, together with the rules.\n  No: only the rules are checked.');
    if (await yesNo('  Run your project\'s own checks each time the AI\'s work is checked?', 'steps', true)) options.steps = suggested;
  }
  const detection = detectExisting(root, options, projects);
  const actions: Partial<Record<PackId, Action>> = {};
  const present = (d: (typeof detection.packs)[number]) => d.files.filter((f) => f.state !== 'missing').length;
  const wanted = detection.packs.filter((d) => options.packs.includes(d.pack));
  const clashes = wanted.filter((d) => d.recommend !== 'new' || present(d) > 0);
  for (const d of wanted) if (!clashes.includes(d)) actions[d.pack] = 'new';
  const title = (id: Action) => ACTIONS.find((a) => a.id === id)?.title ?? id;
  const label = (id: PackId) => PACKS.find((p) => p.id === id)?.title ?? id;
  if (clashes.length) {
    say('\n  You already have some of these files. This is what we suggest:');
    for (const d of clashes) {
      say(`    ${label(d.pack).padEnd(28)} ${title(d.recommend)}`);
      say(`      ${d.files.length ? `you have ${present(d)} of ${d.files.length}` : 'you have your own'}`);
    }
    const each = (await choose('Is that all right?', 'action-mode', ['Yes, do that (recommended)', 'No, let me decide for each one'], 1)) === '2';
    for (const d of clashes) {
      const at = ACTIONS.findIndex((a) => a.id === d.recommend) + 1;
      const a = each ? Number(await choose(`${label(d.pack)}:`, `action:${d.pack}`, ACTIONS.map((x) => `${x.title.padEnd(36)} ${x.explain}`), at)) : at;
      actions[d.pack] = ACTIONS[(Number.isInteger(a) && a >= 1 && a <= ACTIONS.length ? a : at) - 1]?.id ?? d.recommend;
    }
  }
  if (actions['agent-hooks'] === 'keep' && options.packs.includes('continuity')) {
    options.sessionHook = await yesNo('  Your own automatic checks stay. Also tell the AI where you left off each time?', 'session-hook', true);
  }
  if (options.steps.fast.length || options.steps.full.length) {
    say('\n  Tests can be slow.\n  Yes: they run in the background and the AI keeps working; it must not call the work verified until they finish.\n  No: the AI waits for each run to finish before it goes on.');
    const background = await yesNo('  Let the AI keep working while they run?', 'slow-checks', options.slowChecks === 'background' || !existing);
    options.slowChecks = background ? 'background' : 'wait';
  }
  say('\n  Yes: a short note pointing to the rules is added to the AI\'s instruction file (such as CLAUDE.md).\n  No: the rules exist, but nothing tells the AI to read them.');
  options.agentPointers = await yesNo('  Tell the AI about these rules by adding a short note to its instruction file?', 'agent-pointers', options.agentPointers);
  if (detection.others.length) say(`  We will not touch: ${detection.others.map((x) => x.path).join(', ')}`);
  return { options, actions };
}

type AgentName = NonNullable<StandardsOptions['agents']>[number];
const AGENT_NAMES: AgentName[] = ['claude', 'gemini', 'codex'];

/**
 * Which providers' instruction files the kit may write. A repository that allows one provider must be able to say so:
 * files for the others would trip its own governance.
 */
export async function askAgents(
  ask: Ask,
  say: (text: string) => void,
  current: StandardsOptions['agents'],
): Promise<AgentName[]> {
  const now = current?.length ? current : AGENT_NAMES;
  const shown = now.length === AGENT_NAMES.length ? 'all' : now.join(',');
  say('\n  Which AI tools may work on this project?');
  say('    Type claude, gemini, codex, or all.');
  say('    If your company allows only one, name only that one: its own checks may reject the others.');
  for (let tries = 0; tries < 3; tries += 1) {
    const typed = (await ask(`  AI tools (Enter = ${shown}) `, 'agents', shown, { label: 'Which AI tools may work on this project?', help: 'If your company allows only one, tick only that one: its own checks may reject the others.', kind: 'checks', value: now.join(','), options: AGENT_NAMES.map((n) => ({ value: n, label: n })) })).trim().toLowerCase() || shown;
    const names = typed === 'all' ? AGENT_NAMES : typed.split(/[\s,]+/).filter(Boolean);
    const unknown = names.filter((n) => !(AGENT_NAMES as string[]).includes(n));
    if (unknown.length || !names.length) { say(`  not known: ${unknown.join(', ') || '(nothing)'}`); continue; }
    return AGENT_NAMES.filter((n) => names.includes(n));
  }
  throw new Error(`no valid choice of coding agents; set it to one or more of: ${AGENT_NAMES.join(', ')}, or all`);
}

/**
 * One project the person registers during setup, by its folder. What it is and how it starts are read from the folder
 * (a .NET solution, a Flutter app, a database, package.json scripts ...); the start command is asked only when nothing
 * there says. A wrong answer is reported and skipped; the setup goes on.
 */
export async function askProject(
  ask: Ask, say: (text: string) => void,
  root: string, cwd: string, registered: ExtraProject[],
): Promise<ExtraProject | null> {
  const typed = (await ask(`  Which folder is it? A path inside ${root}, such as src/backend: `, 'project:dir', '', { label: 'Which folder is it?', help: `A path inside ${root}, such as src/backend.`, kind: 'text', skip: { value: '', label: 'Never mind' } })).trim();
  if (!typed) return null;
  const dir = resolve(root, typed);
  const config: Config = { extraProjects: registered };
  try {
    const known = whatIsThere(dir, root, config);
    if (known) { say(`  ${known}`); return null; }
    const detected = detectStart(dir);
    if (detected) say(`  ${relative(root, dir) || '.'}: ${detected}`);
    const name = (await ask(`  Its name (Enter = ${defaultName(dir)}) `, 'project:name', defaultName(dir), { label: 'What is it called?', kind: 'text', value: defaultName(dir) })).trim() || defaultName(dir);
    const command = detected ? '' : (await ask('  Nothing in that folder says how it starts. Its start command, such as npm run dev: ', 'project:command', '', { label: 'How does it start?', help: 'Nothing in that folder says it. A command such as npm run dev.', kind: 'text' })).trim();
    const entry = newProject([name, '--dir', dir, ...(command ? ['--command', command] : [])], root, cwd, config);
    say(`  added ${entry.name}: ${entry.command ?? detected} in ${entry.dir}`);
    return entry;
  } catch (err) {
    say(`  not added: ${(err as Error).message}`);
    return null;
  }
}

/** Numbers or names, comma separated. Enter keeps what is set now; "none" clears it. */
async function pickProjects(
  ask: Ask, say: (text: string) => void, question: string, names: string[], key: string, current: string[] | undefined, emptyLabel: string,
): Promise<string[]> {
  if (!names.length) return [];
  const keep = (current ?? []).filter((n) => names.includes(n));
  const cells = names.map((n, i) => `${i + 1}) ${n}`);
  const wide = Math.max(...cells.map((c) => c.length)) + 3;
  const across = Math.max(1, Math.floor(68 / wide));
  const menu = Array.from({ length: Math.ceil(cells.length / across) }, (_, row) => `    ${cells.slice(row * across, (row + 1) * across).map((c) => c.padEnd(wide)).join('').trimEnd()}`).join('\n');
  for (let tries = 0; ; tries++) {
    const answer = await ask(`\n  ${question}\n\n${menu}\n  Type numbers such as 1,3 or none (Enter = ${keep.join(', ') || emptyLabel}) `, key, '', { label: question.trim(), kind: 'checks', value: keep.map((n) => names.indexOf(n) + 1).join(','), none: 'none', options: names.map((n, i) => ({ value: String(i + 1), label: n })) });
    if (answer === '') return keep;
    if (/^none$/i.test(answer)) return [];
    const chosen: string[] = [];
    const unknown: string[] = [];
    for (const part of answer.split(/[,\s]+/).filter(Boolean)) {
      const n = Number(part);
      const name = Number.isInteger(n) && n >= 1 && n <= names.length ? names[n - 1] : names.find((x) => x === part);
      if (!name) unknown.push(part);
      else if (!chosen.includes(name)) chosen.push(name);
    }
    if (!unknown.length || tries >= 2) return chosen;
    say(`  Not in the list: ${unknown.join(', ')}. Please try again.`);
  }
}

export interface ToolCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function checkTools(): Promise<ToolCheck[]> {
  const out: ToolCheck[] = [];
  const probe = async (name: string, cmd: string, args: string[], why: string) => {
    const r = await runCapture(cmd, args, 8000);
    const first = (r.stdout || r.stderr).split(/\r?\n/)[0]?.trim() ?? '';
    out.push({ name, ok: r.code === 0, detail: r.code === 0 ? `${first}   (${why})` : `not found   (${why})` });
  };
  out.push({ name: 'Node.js', ok: true, detail: `${process.version}   (runs onecrew)` });
  await probe('git', 'git', ['--version'], 'branch and change status');
  await probe('Docker', 'docker', ['--version'], 'projects that run in containers');
  if (process.platform === 'win32') await probe('PowerShell', 'powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], 'dev-run launchers');
  else await probe('bash', 'bash', ['--version'], 'dev-run launchers');
  return out;
}
