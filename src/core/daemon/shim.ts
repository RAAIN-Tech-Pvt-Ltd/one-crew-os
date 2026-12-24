/**
 * onecrew-shim: one small process per running service or job.
 *
 * It exists because a child started directly by the daemon dies with the daemon on Windows (Node puts it in a
 * kill-on-close job), while a detached child has no console and PowerShell cannot run in it. The shim is started
 * detached (so it outlives the daemon), starts the project (which gets its own hidden console), and then:
 *   - appends the project's output to the log file,
 *   - listens on a private pipe/socket for input, so `send` works even after the daemon was restarted,
 *   - writes the real exit code to a file when the project ends, so a daemon that was not running at the time still knows it.
 * Stopping a service means ending the shim's process tree.
 *
 * Usage: shim.ts --log F --exit F --run F --pipe ENDPOINT --cwd DIR [--shell] -- command [args...]
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const flags = split >= 0 ? argv.slice(0, split) : argv;
const command = split >= 0 ? argv.slice(split + 1) : [];

function flag(name: string): string {
  const i = flags.indexOf(name);
  const v = i >= 0 ? flags[i + 1] : undefined;
  if (!v) {
    console.error(`onecrew-shim: ${name} is required`);
    process.exit(2);
  }
  return v;
}

const logFile = flag('--log');
const exitFile = flag('--exit');
const runFile = flag('--run');
const endpoint = flag('--pipe');
const cwd = flag('--cwd');
const useShell = flags.includes('--shell');

function finish(record: Record<string, unknown>, code: number): never {
  try { writeFileSync(exitFile, JSON.stringify({ ...record, at: Date.now() })); } catch { /* nothing more can be done */ }
  process.exit(code);
}

const fd = openSync(logFile, 'a');
let child;
try {
  // Not detached: on POSIX the child stays in the shim's process group so one group signal ends the whole tree;
  // on Windows the child gets its own hidden console.
  child = useShell
    ? spawn(command.join(' '), { cwd, shell: true, windowsHide: true, stdio: ['pipe', fd, fd] })
    : spawn(command[0] ?? '', command.slice(1), { cwd, windowsHide: true, stdio: ['pipe', fd, fd] });
} catch (err) {
  finish({ code: null, error: (err as Error).message }, 127);
}
closeSync(fd);

child.stdin?.on('error', () => { /* the project closed its input */ });
child.on('error', (err) => finish({ code: null, error: err.message }, 127));

try { writeFileSync(runFile, JSON.stringify({ shimPid: process.pid, childPid: child.pid ?? null, startedAt: Date.now() })); } catch { /* the daemon also learns the pid from the process table */ }

const server = createServer((socket) => {
  socket.on('data', (d) => { child.stdin?.write(d); });
  socket.on('error', () => { /* a client that vanished is not our problem */ });
});
server.on('error', () => { /* without the input pipe the project still runs, just without `send` */ });
if (process.platform !== 'win32') { try { rmSync(endpoint, { force: true }); } catch { /* ignore */ } }
server.listen(endpoint);

child.on('exit', (code, signal) => {
  server.close();
  finish({ code, signal }, code ?? 1);
});

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(sig, () => {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
    setTimeout(() => finish({ code: null, signal: sig }, 143), 500).unref();
  });
}
