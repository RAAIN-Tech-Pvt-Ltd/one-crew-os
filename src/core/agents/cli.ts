/**
 * `onecrew agent`: which of the supported agents (Claude Code, Gemini CLI, OpenAI Codex) are installed here, whether a
 * key variable is set for each (names only, never values), and which one this workspace uses.
 */
import { VERSION } from '../daemon/supervisor.ts';
import { banner } from '../../ui/brand.ts';
import { runTurns } from '../agentpane/turn.ts';
import { servePermit } from '../agentpane/permit.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '../daemon/client.ts';
import { dataHome, workspacePaths } from '../paths.ts';
import { chooseAccount } from '../agentops/accounts.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import { review } from '../agentops/review.ts';
import type { ReviewDeps } from '../agentops/review.ts';
import { LedgerStore } from '../ledger/store.ts';
import { hostname } from 'node:os';
import { discoverProjects, findWorkspaceRoot, loadConfig } from '../workspace.ts';
import { ACCOUNT_AGENTS, describeSetting, detectAll, findProvider, invocation, parseAgentSetting, which } from './providers.ts';
import { OLLAMA_DOCS, OLLAMA_INSTALL, OLLAMA_SETTINGS, ollamaHost, ollamaLine, ollamaModel, ollamaPull, ollamaState, ollamaUrl, type OllamaState } from './ollama.ts';
import { localNote, localPlan } from './local-endpoint.ts';
import { ensureInstalled, npmPackage } from './ensure.ts';
import { addTool, allTools, findTool, removeTool, unsafeForShim } from './tools.ts';
import { acpRun, agentTask, TASK_USAGE } from './tasks.ts';
import { currentStyle } from '../style.ts';
import { choiceFor, FORBIDDEN, forbiddenProviders } from '../routing/policy.ts';
import { ROUTE_PROVIDERS } from '../routing/route.ts';
import { claudeDefinitions, subagentModels } from '../routing/subagents.ts';
import { providerOf } from '../agentops/accounts.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import { installCommand, registryCommand } from './registry.ts';
import { onecrewEntry } from '../entry.ts';
import { runsCommand } from '../runs/cli.ts';
import { RunStore } from '../runs/store.ts';
import { starterFor } from '../runs/start.ts';
import { createInterface } from 'node:readline/promises';
import type { Detected } from './providers.ts';
import { rulesFor } from '../agentpane/rules.ts';

export const AGENT_VERBS = new Set(['agent', 'agents']);

export interface AgentVerbIO {
  /** Runs the agent's own CLI with the terminal (replaced in tests). Resolves to its exit code. */
  run?: (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<number>;
  out: (t: string) => void;
  env?: NodeJS.ProcessEnv;
  /** Replaces how a review finds and starts agents (tests). */
  reviewer?: Partial<Pick<ReviewDeps, 'spawner' | 'has'>>;
  /** Writes the setting through the daemon (replaced in tests). */
  save?: (root: string, value: string) => Promise<unknown>;
  /** Reads the local Ollama server (replaced in tests). */
  ollama?: (host: string) => Promise<{ installed: boolean; local: OllamaState | null }>;
  /** Pulls a local model (replaced in tests). */
  ollamaPull?: (model: string, host: string) => Promise<string>;
}

/** What the surfaces know about Ollama: whether its command is on PATH and what its server holds. */
async function probeOllama(host: string): Promise<{ installed: boolean; local: OllamaState | null }> {
  return { installed: Boolean(await which('ollama')), local: await ollamaState(fetch, host) };
}

export const USAGE = `onecrew agent                      the supported agents: installed or not, version, key variable set, instruction file
onecrew agent use <provider> [cli|apikey|later]   the agent this workspace uses (claude, gemini, codex; also chatgpt, openai)
onecrew agent start <agent|any command> [project] [--account <id>|auto|none] [--local [model]] [--endpoint <host>] [-- args]   open its own screen
                                                --local runs it against the Ollama server on this machine; no account, no key
onecrew agent login <agent>                     start its sign-in
onecrew agent ollama [pull <model>]             the local model server: what it holds; pull a model
onecrew agent add <id> --command <program> [--name <name>] [--acp "<args>"]  add a tool of your own    onecrew agent remove <id>
${TASK_USAGE}
onecrew agent review ["what to look at"] [--by claude|codex|gemini] [--author <agent>] [--base <ref>] [--project p] [--account <id>]
                                                another agent reads your changes, without editing them
onecrew agent registry [word]                   agents in the public ACP registry
onecrew agent install <id>                      record one, after showing its command
With several accounts the one with room is chosen for you. Find them: onecrew account discover. A new one:
onecrew account add <id> --provider <p>, then onecrew account login <id>.`;

export async function runAgentVerb(args: string[], json: boolean, from: string, io: AgentVerbIO): Promise<number> {
  const env = io.env ?? process.env;
  const [, sub = 'list', ...rest] = args;
  const root = findWorkspaceRoot(resolve(from));
  const current = root ? loadConfig(workspacePaths(root).config).agent : undefined;

  if (sub === 'list' || sub === 'status') {
    const found = await detectAll(env);
    const host = ollamaHost(env, root);
    const ollama = await (io.ollama?.(host) ?? probeOllama(host));
    if (json) { io.out(JSON.stringify({ chosen: current ?? null, agents: found, local: ollama.installed ? { host: ollamaUrl(host), models: ollama.local?.models ?? [] } : null }, null, 2)); return 0; }
    for (const d of found) io.out(line(d, current?.provider === d.id));
    io.out('');
    io.out('Other agents (open any with: onecrew agent start <name>)');
    for (const t of allTools().filter((x) => !ACCOUNT_AGENTS.some((p) => p.id === x.id))) {
      const here = await which(t.command);
      io.out(`  ${t.id.padEnd(9)} ${t.name.padEnd(23)} ${here ? 'installed' : `not installed: ${t.install ?? t.command}`}${t.own ? '   (yours)' : ''}`);
    }
    io.out('Any other command on your PATH works too.');
    io.out('');
    io.out('Local models');
    if (!ollama.installed) io.out(`  ollama    a model server on this machine; no account, no key. Not installed: ${OLLAMA_INSTALL}   (${OLLAMA_DOCS})`);
    else io.out(`  ollama    a model server on this machine; no account, no key. ${ollamaLine(ollama.local, host)}`);
    io.out(`            ${OLLAMA_SETTINGS}`);
    io.out('');
    io.out(root ? `This workspace: ${describeSetting(current)}. Change it with: onecrew agent use <provider> [cli|apikey|later]` : 'No workspace here, so no agent is chosen.');
    const missing = found.filter((d) => !d.path);
    for (const d of missing) {
      const p = ACCOUNT_AGENTS.find((x) => x.id === d.id)!;
      io.out(`  install ${p.name}: ${p.install}   (current steps: ${p.docs})`);
    }
    return 0;
  }

  if (sub === 'start' || sub === 'login') {
    const split = rest.indexOf('--');
    let words = split >= 0 ? rest.slice(0, split) : rest;
    const at = words.indexOf('--account');
    const wanted = at >= 0 ? words[at + 1] : sub === 'start' ? 'auto' : 'none';
    if (!wanted) { io.out('--account takes an account id, auto or none'); return 2; }
    if (at >= 0) words = words.filter((_, i) => i !== at && i !== at + 1);
    // A local session: `--local [model]` and `--endpoint <host>` are this session only, never a saved setting.
    const endpointAt = words.indexOf('--endpoint');
    if (endpointAt >= 0 && !words[endpointAt + 1]) { io.out('--endpoint takes a host, for example 127.0.0.1:11434'); return 2; }
    const endpoint = endpointAt >= 0 ? words[endpointAt + 1] : undefined;
    if (endpointAt >= 0) words = words.filter((_, i) => i !== endpointAt && i !== endpointAt + 1);
    const localAt = words.indexOf('--local');
    const projects = root ? discoverProjects(root, loadConfig(workspacePaths(root).config)) : [];
    let localModel: string | undefined;
    if (localAt >= 0) {
      const next = words[localAt + 1];
      // A model may be named after --local; a project or agent name is not swallowed as one.
      const isName = next !== undefined && !next.startsWith('--') && !projects.some((p) => p.name === next);
      if (isName) { localModel = next; words = words.filter((_, i) => i !== localAt && i !== localAt + 1); }
      else words = words.filter((_, i) => i !== localAt);
    }
    const localWanted = localAt >= 0 || endpointAt >= 0;
    const extra = split >= 0 ? rest.slice(split + 1) : [];
    const [first, second] = words;
    const option = words.find((w) => w.startsWith('--'));
    if (option === '--help') { io.out(USAGE); return 0; }
    if (option) { io.out(`agent ${sub} has no option '${option}'. An option for the agent itself goes after --, for example: onecrew agent ${sub} ${words.find((w) => !w.startsWith('--')) ?? 'claude'} -- ${option}`); return 2; }
    // A known agent, else a project name (for the chosen agent), else any command you have on PATH.
    const known = first ? findTool(first) : undefined;
    const isProject = !known && first !== undefined && projects.some((p) => p.name === first);
    const named = known ?? (first && !isProject ? ((await which(first)) ? { id: first, name: first, command: first } : undefined) : undefined);
    if (first && !named && !isProject) { io.out(`'${first}' is not an agent onecrew knows, a project, or a command on your PATH. List: onecrew agent`); return 2; }
    const projectName = isProject ? first : second;
    let tool = named ?? (current ? findTool(current.provider) : undefined);
    if (!tool) for (const t of allTools()) if (await which(t.command)) { tool = t; break; }
    if (!tool) { io.out('no coding agent is installed. List them: onecrew agent'); return 1; }
    if (tool.acpOnly) { io.out(`${tool.name} was recorded from the registry for tasks only: onecrew agent task ${tool.id} "<what to do>"`); return 1; }
    const command = env[`ONECREW_AGENT_${tool.id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_COMMAND`]?.trim() || tool.command;
    // A command named by a variable is the person's choice, and a replaced runner is a test: neither installs.
    const path = await which(command) ?? (command === tool.command && !io.run && npmPackage(tool.install) ? await ensureInstalled(tool, io.out) : null);
    if (!path) { io.out(`${tool.name} is not installed. Install it: ${tool.install ?? command}${tool.docs ? `   (${tool.docs})` : ''}`); return 1; }
    let dir = root ?? resolve(from);
    if (projectName) {
      const project = projects.find((p) => p.name === projectName);
      if (!project) { io.out(`no project '${projectName}'. Projects: ${projects.map((p) => p.name).join(', ') || 'none'}`); return 2; }
      dir = project.dir;
    }
    let args = extra;
    if (sub === 'login') {
      if (!tool.signIn) { io.out(`${tool.name} has no sign-in command: ${tool.signInNote ?? 'sign in inside it'}. Open it with: onecrew agent start ${tool.id}`); return 0; }
      args = [...tool.signIn, ...extra];
    } else if (tool.readFlag && existsSync(join(dir, tool.readFlag.file))) args = [...tool.readFlag.args, ...extra];
    if (sub === 'start') {
      for (const line of banner(process.stdout.columns ?? 80, VERSION, { tty: Boolean(process.stdout.isTTY) })) io.out(line);
      const { style } = currentStyle(dir, env);
      if (style.instruction) {
        io.out(`Response style: ${style.label} (switch with: onecrew style).`);
        // With the standards kit, Claude Code's own hooks carry the style and follow later switches. Without it, pass it once.
        if (tool.id === 'claude' && !findStandardsRoot(dir) && unsafeForShim(path, [style.instruction]) === null) args = [...args, '--append-system-prompt', style.instruction];
      }
    }
    const provider = providerOf(tool.id) ?? tool.id;
    if (sub === 'start' && forbiddenProviders(dir).includes(provider)) { io.out(`${tool.name} is not started: ${FORBIDDEN}`); return 1; }
    // The model you set for sessions, unless the command line already names one.
    if (sub === 'start' && !localWanted && (ROUTE_PROVIDERS as readonly string[]).includes(provider) && !args.includes('--model')) {
      const ops = new AgentOpsStore(join(dataHome(env), 'agentops'));
      const set = choiceFor('session', provider, ops.home, dir, ops.catalog());
      if (set?.model) { io.out(`Model: ${set.model} (${set.source === 'yours' ? 'your' : 'the project\'s'} list; onecrew models).`); args = [...args, '--model', set.model]; }
    }
    if (sub === 'start' && !localWanted && provider === 'claude') {
      const ops = new AgentOpsStore(join(dataHome(env), 'agentops'));
      const models = subagentModels('claude', ops.home, dir, ops.catalog());
      const definitions = JSON.stringify(claudeDefinitions(models, dir));
      if (definitions !== '{}' && !args.includes('--agents') && unsafeForShim(path, [definitions]) === null) { args = [...args, '--agents', definitions]; io.out(`Sub-agents: ${models.map((m) => `${m.name} on ${m.model}`).join(', ')} (onecrew models).`); }
    }
    // A local session is built here, after the tool is known, so an unsupported pairing is refused with its reason
    // instead of starting a session that would quietly call the cloud.
    let localEnv: Record<string, string> = {};
    if (localWanted) {
      const host = endpoint ?? ollamaHost(env, root);
      const live = await (io.ollama?.(host) ?? probeOllama(host));
      if (!live.installed) { io.out(`Ollama is not installed: ${OLLAMA_INSTALL}   (${OLLAMA_DOCS})`); return 1; }
      if (!live.local) { io.out(`Ollama is not running on ${ollamaUrl(host)}. Start it (ollama serve, or open the Ollama app), then pull a model: onecrew agent ollama pull <model>`); return 1; }
      const model = localModel ?? ollamaModel(root) ?? live.local.models[0]?.name;
      if (!model) { io.out(`the Ollama server on ${ollamaUrl(host)} holds no model. Pull one: onecrew agent ollama pull <model>`); return 1; }
      const plan = localPlan(tool.id, model, host);
      if (!plan.ok) { io.out(`not started: ${plan.why}. ${plan.instead}`); return 2; }
      for (const warning of plan.warnings) io.out(`Warning: ${warning}`);
      io.out(localNote(tool.id, model, host));
      // The overlay goes to this child only; the parent environment is never written, so nothing is left to clear.
      localEnv = plan.env;
      args = [...plan.args, ...args];
    }
    const unsafe = unsafeForShim(path, args);
    if (unsafe !== null) { io.out(`not started: Windows would misread this argument: ${unsafe}`); return 2; }
    const choice = chooseAccount(new AgentOpsStore(join(dataHome(env), 'agentops')), tool.id, wanted, env);
    if (!choice.ok) { io.out(choice.problem); return 1; }
    if (choice.note) io.out(choice.note);
    // Personal rules reach sessions started in OneCrew; no provider's launch option for them is verified, so say so.
    const mine = rulesFor(dataHome(env), { session: '', repo: root ?? dir, agent: tool.id, account: choice.account?.id ?? tool.id });
    if (mine.length) io.out(`Your rules (${mine.map((a) => a.rule.id).join(', ')}) are not passed to ${tool.name} started this way; sessions started in OneCrew receive them. See: onecrew rules show`);
    io.out(`${tool.name} in ${dir}. Leave it with its own quit command to come back.`);
    const inv = invocation(path, args);
    return (io.run ?? runWithTerminal)(inv.file, inv.args, dir, { ...choice.env, ...localEnv, ONECREW_AGENT: tool.id });
  }

  if (['observe', 'audit', 'interfere', 'redirect', 'modify', 'pause', 'resume', 'stop'].includes(sub)) {
    const at = findWorkspaceRoot(from) ?? resolve(from);
    return runsCommand([sub, ...rest], { out: io.out, store: new RunStore(at), start: starterFor(at) });
  }
  if (sub === 'turn') return runTurns(process.cwd(), rest[0] ?? '', io.out, env);
  if (sub === 'permit') {
    // A scheduled job runs in a worktree: its question belongs to the repository's store, named here.
    const at = rest.indexOf('--root') >= 0 ? rest[rest.indexOf('--root') + 1] : undefined;
    const home = rest.indexOf('--home') >= 0 ? rest[rest.indexOf('--home') + 1] : undefined;
    return servePermit(new PaneStore(at ?? process.cwd(), home), rest[0] ?? '');
  }
  if (sub === 'review') return reviewCommand(rest, json, resolve(from), root, current?.provider, env, io);
  if (sub === 'task') return agentTask(rest, from, { out: io.out, env, entry: onecrewEntry() });
  if (sub === 'acp-run') return acpRun(rest, { out: io.out, env, entry: onecrewEntry() }, process.stdin);
  if (sub === 'registry' || sub === 'install') {
    const yes = rest.includes('--yes');
    const words = rest.filter((w) => w !== '--yes');
    const rl = sub === 'install' && !yes && process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    try {
      const rio = { out: io.out, ask: rl ? (q: string) => rl.question(q) : null };
      return sub === 'registry' ? await registryCommand(words, rio) : await installCommand(words, yes, rio);
    } finally { rl?.close(); }
  }
  if (sub === 'add') {
    const flag = (n: string) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
    const id = rest[0]?.toLowerCase();
    if (!id || id.startsWith('--')) { io.out('usage: onecrew agent add <id> --command <program> [--name "Display name"]'); return 2; }
    const acp = flag('--acp')?.split(/\s+/).filter(Boolean);
    addTool({ id, name: flag('--name') ?? id, command: flag('--command') ?? id, ...(acp ? { acp } : {}) });
    io.out(`added ${id}. Open it with: onecrew agent start ${id}`);
    return 0;
  }
  if (sub === 'remove') {
    const gone = rest[0] ? removeTool(rest[0].toLowerCase()) : false;
    io.out(gone ? `removed ${rest[0]}` : 'nothing of yours by that id (built-in entries stay)');
    return gone ? 0 : 2;
  }

  if (sub === 'ollama') {
    const [what, name] = rest;
    const host = ollamaHost(env, root);
    if (what === 'pull') {
      if (!name) { io.out('usage: onecrew agent ollama pull <model>'); return 2; }
      if (!json) io.out(`Pulling ${name} with the Ollama server on ${ollamaUrl(host)}. This can take minutes.`);
      try {
        const status = await (io.ollamaPull?.(name, host) ?? ollamaPull(name, fetch, host));
        io.out(json ? JSON.stringify({ pulled: name, status, host: ollamaUrl(host) }) : `Pulled ${name}: ${status}. List what it holds: onecrew agent ollama`);
        return 0;
      } catch (e) {
        io.out((e as Error).message);
        return 1;
      }
    }
    if (what) { io.out(USAGE); return 2; }
    const ollama = await (io.ollama?.(host) ?? probeOllama(host));
    if (json) { io.out(JSON.stringify({ installed: ollama.installed, host: ollamaUrl(host), models: ollama.local?.models ?? [] }, null, 2)); return ollama.installed && ollama.local ? 0 : 1; }
    if (!ollama.installed) { io.out(`Ollama is not installed: ${OLLAMA_INSTALL}   (${OLLAMA_DOCS})`); return 1; }
    // A stopped server is an actionable state, so the exit code says it: nothing ran.
    io.out(`Ollama ${ollamaLine(ollama.local, host)}.`);
    io.out(OLLAMA_SETTINGS);
    return ollama.local ? 0 : 1;
  }

  if (sub === 'use') {
    const [name, auth] = rest;
    if (!name) { io.out(USAGE); return 2; }
    if (!root) { io.out('This folder is not in a repository that was set up. Run onecrew setup in yours, or name it with -C <folder>.'); return 2; }
    const p = findProvider(name);
    // Validate here first so a mistake never reaches the daemon; the daemon validates again.
    const setting = parseAgentSetting(p && auth ? `${p.id}:${auth}` : name, current);
    await (io.save ?? saveThroughDaemon)(root, `${setting.provider}:${setting.auth}`);
    io.out(`This workspace now uses ${describeSetting(setting)}.`);
    const info = ACCOUNT_AGENTS.find((x) => x.id === setting.provider)!;
    if (setting.auth === 'apikey') io.out(`  ${info.name} reads the key from ${info.keyEnv.join(' or ')} in your environment or secret manager. onecrew stores no key.`);
    if (setting.auth === 'cli') io.out(`  Sign in through ${info.name} itself (${[info.command, ...info.signIn].join(' ')}), or per account: onecrew account login <id>.`);
    io.out(`  Its instruction file is ${info.instructions}; onecrew standards install writes it.`);
    return 0;
  }

  io.out(USAGE);
  return sub === 'help' || sub === '--help' ? 0 : 2;
}

async function reviewCommand(args: string[], json: boolean, from: string, root: string | null, chosen: string | undefined, env: NodeJS.ProcessEnv, io: AgentVerbIO): Promise<number> {
  const flags: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (['--by', '--base', '--project', '--account', '--author'].includes(a) && args[i + 1]) flags[a] = args[++i] as string;
    else if (a.startsWith('--')) { io.out(`unknown or empty option ${a}\n${USAGE}`); return 2; }
    else words.push(a);
  }
  let cwd = from;
  if (flags['--project']) {
    const project = root ? discoverProjects(root, loadConfig(workspacePaths(root).config)).find((p) => p.name === flags['--project']) : undefined;
    if (!project) { io.out(`no project '${flags['--project']}'`); return 2; }
    cwd = project.dir;
  }
  const author = flags['--author'] === 'ollama' || flags['--author'] === 'Ollama' ? 'ollama' : findProvider(flags['--author'] ?? chosen ?? 'claude')?.id;
  if (!author) { io.out('--author is claude, codex, gemini or ollama'); return 2; }
  const store = new AgentOpsStore(join(dataHome(env), 'agentops'));
  if (!json) io.out('Reviewing. This takes a few minutes.');
  let outcome;
  try {
    outcome = await review(
      { store, ledger: new LedgerStore(store.ledgerRoot(), hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine'), env, ...(io.reviewer ?? {}) },
      { cwd, author, by: flags['--by'], account: flags['--account'], base: flags['--base'], focus: words.join(' ') },
    );
  } catch (e) {
    io.out(`not reviewed: ${(e as Error).message.split('\n')[0]}`);
    return 1;
  }
  if (json) { io.out(JSON.stringify(outcome, null, 2)); return outcome.status === 'failed' || (outcome.status === 'reviewed' && outcome.changedTree) ? 1 : 0; }
  if (outcome.status === 'nothing') { io.out('There is nothing to review: no uncommitted work and nothing this branch adds.'); return 0; }
  for (const t of outcome.tried) io.out(`  skipped ${t}`);
  if (outcome.status === 'failed') { io.out(`Not reviewed: ${outcome.reason}.`); return 1; }
  io.out(`\nReviewed by ${outcome.reviewer} (account ${outcome.account}), against ${outcome.against}${outcome.truncated ? ', in part: the changes are large' : ''}.`);
  if (outcome.sameAsAuthor) io.out(`This is a fresh session of the same agent, not a second one.`);
  io.out(`\n${outcome.text}\n`);
  io.out('This is one agent\'s opinion, not a check that passed. Verify a finding before acting on it.');
  if (outcome.changedTree) { io.out('Warning: files changed while the reviewer ran. Check git status before trusting them.'); return 1; }
  return 0;
}

function line(d: Detected, chosen: boolean): string {
  const state = d.path ? `installed${d.version ? ` (${d.version})` : ''}` : 'not installed';
  const keys = d.keysSet.length ? `key set in ${d.keysSet.join(', ')}` : 'no key variable set';
  return `${chosen ? '*' : ' '} ${d.id.padEnd(7)} ${d.name.padEnd(23)} ${state.padEnd(36)} ${keys.padEnd(32)} reads ${d.instructions}`;
}

async function saveThroughDaemon(root: string, value: string): Promise<unknown> {
  const client = await Client.open(root);
  try {
    return await client.call('config', { action: 'set', key: 'agent', value });
  } finally {
    client.close();
  }
}

function runWithTerminal(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd, env, stdio: 'inherit' });
    child.on('error', () => done(1));
    child.on('exit', (code) => done(code ?? 1));
  });
}
