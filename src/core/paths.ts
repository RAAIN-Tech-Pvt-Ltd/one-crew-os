import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

/** Where onecrew keeps its own data. Nothing is written into the managed repositories. */
export function dataHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ONECREW_HOME) return resolve(env.ONECREW_HOME);
  if (process.platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'onecrew');
  return join(env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'onecrew');
}

export function normalizeRoot(root: string): string {
  const r = resolve(root);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

export function workspaceId(root: string): string {
  const hash = createHash('sha1').update(normalizeRoot(root)).digest('hex').slice(0, 10);
  const name = basename(resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ws';
  return `${name}-${hash}`;
}

export interface WorkspacePaths {
  id: string;
  dir: string;
  logs: string;
  state: string;
  config: string;
  daemonInfo: string;
  daemonLog: string;
  endpoint: string;
}

/**
 * A Unix socket path must fit in sun_path: 108 bytes on Linux and 104 on macOS, the terminating byte included. A deep
 * home or state folder would make the daemon fail to listen, so a long path moves to a short per-user folder, named
 * by a hash of the long one. The folder is created private (0700) and checked by the daemon; the token still guards it.
 */
export const SOCKET_LIMIT = 100;

export function socketPath(dir: string, env: NodeJS.ProcessEnv = process.env, uid: number = process.getuid?.() ?? 0): string {
  const near = join(dir, 'daemon.sock');
  if (Buffer.byteLength(near) <= SOCKET_LIMIT) return near;
  const name = `${createHash('sha256').update(dir).digest('hex').slice(0, 16)}.sock`;
  const runtime = env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, 'onecrew', name) : '';
  if (runtime && Buffer.byteLength(runtime) <= SOCKET_LIMIT) return runtime;
  const temp = join(tmpdir(), `onecrew-${uid}`, name);
  if (Buffer.byteLength(temp) <= SOCKET_LIMIT) return temp;
  return join('/tmp', `onecrew-${uid}`, name);
}

export function workspacePaths(root: string, home: string = dataHome()): WorkspacePaths {
  const id = workspaceId(root);
  const dir = join(home, 'workspaces', id);
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\onecrew-${id}` : socketPath(dir);
  return {
    id,
    dir,
    logs: join(dir, 'logs'),
    state: join(dir, 'state.json'),
    config: join(dir, 'config.json'),
    daemonInfo: join(dir, 'daemon.json'),
    daemonLog: join(dir, 'daemon.log'),
    endpoint,
  };
}
