import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { workspacePaths } from '../paths.ts';
import { waitGone } from '../proc.ts';
import type { WorkspacePaths } from '../paths.ts';
import { PROTOCOL_VERSION, createLineParser, encode, isEvent } from '../protocol.ts';
import type { DaemonEvent, Message, Response } from '../protocol.ts';
import { readJson } from '../state.ts';
import { foreignOwner } from '../tenancy.ts';

export class DaemonError extends Error {}

export class Client {
  readonly paths: WorkspacePaths;
  readonly root: string;
  daemonVersion = '';
  daemonPid = 0;
  private socket: Socket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private handlers = new Set<(e: DaemonEvent) => void>();
  private closeHandlers = new Set<() => void>();
  closed = false;

  private constructor(root: string, paths: WorkspacePaths, socket: Socket) {
    this.root = root;
    this.paths = paths;
    this.socket = socket;
    const parse = createLineParser((m: Message) => {
      if (isEvent(m)) {
        for (const h of this.handlers) h(m);
        return;
      }
      const res = m as Response;
      const p = this.pending.get(res.id);
      if (!p) return;
      this.pending.delete(res.id);
      if (res.ok) p.resolve(res.result);
      else p.reject(new DaemonError(res.error));
    });
    socket.on('data', parse);
    const onClose = () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new DaemonError('lost the connection to the onecrew daemon'));
      this.pending.clear();
      for (const h of this.closeHandlers) h();
    };
    socket.on('close', onClose);
    socket.on('error', () => { /* close follows */ });
  }

  /** Connects to the workspace daemon, starting it if it is not running. */
  static async open(root: string, opts: { autostart?: boolean } = {}): Promise<Client> {
    const paths = workspacePaths(root);
    // Never read another account's daemon token or start a daemon in their folder (#267).
    const foreign = foreignOwner(paths.dir);
    if (foreign) throw new DaemonError(`${foreign}. If ONECREW_HOME is set for everyone, unset it so each account uses its own.`);
    const autostart = opts.autostart ?? true;
    let started = false;
    const deadline = Date.now() + 20000;
    let lastError = 'the daemon did not answer';
    while (Date.now() < deadline) {
      const info = readJson<{ token?: string }>(paths.daemonInfo, {});
      if (info.token) {
        try {
          return await Client.attach(root, paths, info.token);
        } catch (err) {
          lastError = (err as Error).message;
        }
      }
      if (!started) {
        if (!autostart) throw new DaemonError('the onecrew daemon is not running');
        Client.spawnDaemon(root);
        started = true;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new DaemonError(`could not start the onecrew daemon (${lastError}). See ${paths.daemonLog}`);
  }

  private static spawnDaemon(root: string): void {
    const main = fileURLToPath(new URL('./main.ts', import.meta.url));
    const child = spawn(process.execPath, [main, '--workspace', root], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
  }

  private static attach(root: string, paths: WorkspacePaths, token: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const socket = connect(paths.endpoint);
      socket.once('error', (err) => reject(err));
      socket.once('connect', () => {
        const client = new Client(root, paths, socket);
        client
          .call<{ protocol: number; version: string; pid: number }>('hello', { token, protocol: PROTOCOL_VERSION })
          .then((r) => {
            if (r.protocol !== PROTOCOL_VERSION) {
              socket.destroy();
              reject(new DaemonError(`daemon speaks protocol ${r.protocol}, this client ${PROTOCOL_VERSION}; run: onecrew daemon restart`));
              return;
            }
            client.daemonVersion = r.version;
            client.daemonPid = r.pid;
            resolve(client);
          })
          .catch((err: Error) => { socket.destroy(); reject(err); });
      });
    });
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new DaemonError('not connected to the onecrew daemon'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.socket.write(encode({ id, method, params }));
    });
  }

  onEvent(h: (e: DaemonEvent) => void): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  onClose(h: () => void): void {
    this.closeHandlers.add(h);
  }

  close(): void {
    this.socket.destroy();
  }
}

/**
 * Ends the background service and waits until its process has gone: until then it holds its files, folder and address, so
 * whatever follows a stop (an uninstall, a new version, a script) would find them in use.
 */
export async function shutdownDaemon<T = unknown>(client: Pick<Client, 'call'> & { daemonPid?: number }, params: { stopServices: boolean; endSession?: boolean; keepWeb?: boolean }): Promise<T> {
  const pid = client.daemonPid;
  const said = await client.call<T>('shutdown', params);
  if (pid && !(await waitGone(pid, 10_000))) throw new DaemonError(`the background service (pid ${pid}) was asked to stop and is still running`);
  return said;
}

/** Reads daemon.json without connecting: is a daemon recorded, and is its process alive? */
export function recordedDaemon(root: string): { pid: number } | null {
  const info = readJson<{ pid?: number }>(workspacePaths(root).daemonInfo, {});
  return info.pid ? { pid: info.pid } : null;
}
