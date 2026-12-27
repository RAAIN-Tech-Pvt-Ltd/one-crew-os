/**
 * The interactive console: one prompt for the whole workspace, with every project's output interleaved as
 * `[project] line`, tab completion and history. Leaving it never stops running projects.
 */
import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { Client } from '../core/daemon/client.ts';
import type { EntryView, StatusView } from '../core/protocol.ts';
import { paint } from './ansi.ts';
import { ACTIVATION_NOTE, isActivation } from './activation.ts';
import { runInTerminal } from './attach.ts';
import { bare, COMMANDS, execute, HELP, insideText } from './commands.ts';
import type { Ctx } from './commands.ts';
import { colorOf } from './format.ts';
import { runDash, type DashIO } from './dash.ts';
import { createBatcher } from './editor.ts';
import { newScope, promptFor } from './scope.ts';
import { completePath } from './paths.ts';
import { banner } from './brand.ts';
import { fixLine, hintsFor } from './hints.ts';

const BIZ = ['status', 'check', 'new', 'decisions', 'dataroom', 'models', 'run', 'templates', 'fill'];

export async function runConsole(client: Client, opts: { autoDash: boolean; openDeck?: boolean; ready?: () => void }): Promise<'relaunch' | void> {
  let relaunch = false;
  let status: StatusView = await client.call<StatusView>('status');
  const states = new Map<string, EntryView['state']>(status.entries.map((e) => [e.name, e.state]));
  let rl: Interface | null = null;
  // While the loading screen is up and the deck is about to open, nothing else writes: a line would push the loading
  // screen up and its next frame would draw the same words twice.
  let inDash = Boolean(opts.openDeck);
  let attached = false;
  const scope = newScope();
  let quitting = false;
  let wantDash = false;
  let queue: Promise<void> = Promise.resolve();

  // Output is batched: a flood of log lines costs one write and one prompt redraw, not one of each per line.
  const batch = createBatcher((lines) => {
    // An attached program owns the screen; project lines stay in the logs meanwhile.
    if (inDash || attached) return;
    const text = lines.join('\n') + '\n';
    if (rl) {
      process.stdout.write('\r\u001b[2K' + text);
      rl.prompt(true);
    } else {
      process.stdout.write(text);
    }
  });
  const print = (text: string) => { if (!inDash) batch.push(text); };

  /** Only a project's own run gets suggestions: a task or a command typed by hand is already in the person's hands. */
  const suggestFor = (entry: EntryView) => {
    if (entry.kind !== 'service') return;
    if (entry.note) print(paint(`[${entry.name}] ${entry.note}`, 'yellow'));
    const fix = hintsFor(entry, entry.name);
    if (fix.length) print(paint(`  fix:  ${fixLine(fix)}`, 'yellow'));
  };

  client.onEvent((e) => {
    if (e.event === 'log' && !e.muted) {
      const color = colorOf(status, e.name);
      for (const l of e.lines) print(`${paint(`[${e.name}]`, color)} ${l}`);
    } else if (e.event === 'state') {
      const before = states.get(e.entry.name);
      states.set(e.entry.name, e.entry.state);
      if (before === 'running' && e.entry.state === 'exited') {
        print(paint(`[${e.entry.name}] exited ${e.entry.exitCode === null ? '(exit code unknown)' : `with code ${e.entry.exitCode}`}`, e.entry.exitCode === 0 ? 'green' : 'red'));
        suggestFor(e.entry);
      } else if (before === 'running' && e.entry.state === 'lost') {
        print(paint(`[${e.entry.name}] lost: ${e.entry.note ?? ''}`, 'red'));
        suggestFor(e.entry);
      }
    } else if (e.event === 'notice') {
      print(paint(e.text, 'yellow'));
    }
  });
  await client.call('subscribe');
  client.onClose(() => {
    if (inDash) return;
    if (!quitting) { print(paint('lost the connection to the onecrew daemon; run onecrew again to reconnect.', 'red')); finish(); }
  });

  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((r) => { resolveDone = r; });
  const finish = () => {
    if (quitting) return;
    quitting = true;
    batch.flush();
    // Forgets the prompt too: a project line arriving after quit must not redraw a closed one.
    closeLine();
    resolveDone();
  };

  const ctx: Ctx = {
    client,
    scope,
    out: (text) => print(insideText(text)),
    interactive: true,
    json: false,
    ask: (q) => new Promise((resolve) => { batch.flush(); if (rl) rl.question(paint(q, 'green'), resolve); else resolve('0'); }),
    onStarted: () => { if (opts.autoDash) wantDash = true; },
    runAttached: async (cmd, args, cwd) => {
      batch.flush();
      closeLine();
      const reports: string[] = [];
      attached = true;
      try { await runInTerminal(cmd, args, cwd, (t) => reports.push(t)); }
      finally { attached = false; openLine(); }
      for (const t of reports) print(paint(t, 'red'));
    },
    quit: finish,
  };

  const completer = (line: string): [string[], string] => {
    const here = status.projects.find((p) => p.name === scope.active);
    if (here && line.startsWith('!') && line.includes(' ')) {
      const done = completePath(line, here.dir);
      const word = /[^\s!"']*$/.exec(line)?.[0] ?? '';
      return [done.hits, word];
    }
    const words = line.split(/\s+/);
    const last = words.at(-1) ?? '';
    let pool: string[];
    if (words.length <= 1) pool = COMMANDS;
    else if (words[0] === 'biz' && words.length === 2) pool = BIZ;
    else pool = [...status.projects.map((p) => p.name), ...status.entries.map((e) => e.name), 'all'];
    const hits = [...new Set(pool)].filter((x) => x.startsWith(last));
    return [hits.length ? hits : pool, last];
  };

  const onLine = (line: string) => {
    queue = queue.then(async () => {
      if (isActivation(line)) { print(paint(ACTIVATION_NOTE, 'darkgray')); return; }
      const trimmed = bare(line);
      if (!trimmed || trimmed === '?') { if (!trimmed) quick(status, print); else print(HELP); return; }
      if (trimmed === 'deck' || trimmed === 'dash') { wantDash = true; return; }
      if (trimmed === 'reload' && !scope.active) { relaunch = true; finish(); return; }
      try {
        await execute(trimmed, ctx);
        status = await client.call<StatusView>('status');
      } catch (err) {
        print(paint((err as Error).message, 'red'));
      }
    }).then(async () => {
      batch.flush();
      if (wantDash && !quitting) {
        wantDash = false;
        await dash();
      }
      if (!quitting) { rl?.setPrompt(paint(promptFor(scope, status), 'green')); rl?.prompt(); }
    });
  };

  const openLine = () => {
    rl = createInterface({ input: process.stdin, output: process.stdout, completer, terminal: true, historySize: 500 });
    rl.setPrompt(paint(promptFor(scope, status), 'green'));
    rl.on('line', onLine);
    rl.on('SIGINT', () => {
      const typed = rl?.line;
      rl?.write(null, { ctrl: true, name: 'u' });
      process.stdout.write('\n');
      // On an empty line Ctrl+C stops the command run with `!` in the active project.
      const job = !typed && scope.active ? `${scope.active}:sh` : null;
      if (job && states.get(job) === 'running') client.call('stop', { names: [job] }).catch((err: Error) => print(paint(err.message, 'red')));
      rl?.prompt();
    });
    rl.on('close', () => { if (!inDash && !quitting && rl) finish(); });
    rl.prompt();
  };

  const closeLine = () => {
    const r = rl;
    rl = null;
    r?.close();
  };

  const dash = async () => {
    batch.flush();
    closeLine();
    inDash = true;
    const dashIo: DashIO = {
      commands: COMMANDS,
      prompt: () => promptFor(scope, status),
      onFocus: (project) => { if (project !== scope.active) { scope.previous = scope.active; scope.active = project; } },
      active: () => scope.active,
      ready: opts.ready,
      run: async (line, out, ask) => {
        if (bare(line) === 'deck' || bare(line) === 'dash') return;
        let quit = false;
        await execute(line, {
          ...ctx, out, ask, onStarted: undefined, quit: () => { quit = true; },
          // A command that needs the real terminal leaves the deck for its duration, then the deck repaints.
          runAttached: async (cmd, args, cwd) => {
            await (dashIo.suspend ?? (async (body: () => Promise<void>) => body()))(() => runInTerminal(cmd, args, cwd, out));
          },
        });
        return quit ? 'quit' : undefined;
      },
    };
    const result = await runDash(client, dashIo);
    inDash = false;
    // Before anything is asked of the service: that it went away is one reason to start again.
    if (result === 'quit' || result === 'relaunch') { relaunch = result === 'relaunch'; finish(); return; }
    status = await client.call<StatusView>('status');
    quick(status, (t) => process.stdout.write(t + '\n'));
    openLine();
  };

  if (!opts.openDeck) {
    for (const line of banner(process.stdout.columns ?? 80, status.daemon?.version ?? '', { tty: Boolean(process.stdout.isTTY) })) process.stdout.write(line + '\n');
    process.stdout.write(paint(`onecrew: ${status.projects.map((p) => p.name).join(', ')}  (${status.root})`, 'cyan') + '\n');
    quick(status, (t) => process.stdout.write(t + '\n'));
    openLine();
  }
  // Projects the user chose to start automatically come up on the first open of a session.
  try {
    const auto = await client.call<{ start: boolean; names: string[] }>('initialAutoStart');
    if (auto.start && opts.openDeck) await execute('up', { ...ctx, out: () => undefined, ask: null, onStarted: undefined });
    else if (auto.start) {
      process.stdout.write(paint(`starting automatically: ${auto.names.join(', ')}   (change with: config set autoStart ...)\n`, 'darkgray'));
      onLine('up');
    }
  } catch (err) {
    opts.ready?.();
    process.stdout.write(paint(`auto-start was not decided: ${(err as Error).message}   (an older daemon: onecrew daemon restart)\n`, 'red'));
  }
  if (opts.openDeck) onLine('deck');
  await done;
  const still = stillRunning(await client.call<StatusView>('status').catch(() => null));
  if (relaunch) return 'relaunch';
  if (still.length) process.stdout.write(paint(`left running: ${still.join(', ')}. onecrew status shows them; onecrew down stops everything.\n`, 'darkgray'));
}

/** What to report as left running on exit. With no answer from the daemon nothing is known, so nothing is claimed. */
export function stillRunning(status: StatusView | null): string[] {
  return (status?.entries ?? []).filter((e) => e.state === 'running').map((e) => e.name);
}

/** Commands from a pipe, one per line, for scripted use. */
export async function runPiped(client: Client, input: string): Promise<number> {
  let status = await client.call<StatusView>('status');
  client.onEvent((e) => {
    if (e.event === 'log' && !e.muted) for (const l of e.lines) process.stdout.write(`[${e.name}] ${l}\n`);
  });
  await client.call('subscribe');
  let code = 0;
  let quit = false;
  for (const line of input.split(/\r?\n/)) {
    if (quit) break;
    if (!line.trim()) continue;
    try {
      await execute(line, { client, out: (t) => process.stdout.write(t + '\n'), interactive: false, json: false, ask: null, quit: () => { quit = true; } });
      status = await client.call<StatusView>('status');
    } catch (err) {
      process.stderr.write(`${(err as Error).message}\n`);
      code = 1;
    }
  }
  void status;
  return code;
}

function quick(s: StatusView, out: (t: string) => void): void {
  const rows: [string, string][] = [
    ['Run', `start  (${s.defaultProjects.join(', ')})   start <project|all>   stop   restart   status   up (${s.autoStart.join(', ') || 'none chosen'})`],
    ['Deck', 'deck  (every project live on one screen; Esc leaves)'],
    ['Watch', 'logs <name> [n]   mute <name>   unmute <name>'],
    ['Tasks', 'test lint build format [project]   task <project> <name>   tasks   check'],
    ['Refresh', 'reload <project> [full]   rebuild <project>'],
    ['Agents', 'agent   agent start claude|gemini|codex [project]   dispatch "<task>"   style (how agents answer)   agent review   account discover   workflow'],
    ['Monitor', 'deck   logs <name>   usage report   monitor  (dashboard in your browser)'],
    ['Work', 'next   work add "<title>"   git status   pr   tests changed'],
    ['Business', 'biz   biz decisions --proposed   biz check   biz new decision <product> <title>'],
    ['Assets', 'assets   start visuals   task visuals render'],
    ['More', 'help   quit (leaves; projects keep running)   down (stops everything)'],
  ];
  for (const [k, v] of rows) out(`  ${paint(k.padEnd(10), 'green')} ${v}`);
  out(paint('  Enter on an empty line shows this again; ? shows every command.', 'darkgray'));
}
