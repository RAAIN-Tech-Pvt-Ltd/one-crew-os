export const PROTOCOL_VERSION = 1;

export type EntryState = 'idle' | 'running' | 'exited' | 'stopped' | 'lost';

/** What the daemon reports about one service or job. */
export interface EntryView {
  name: string;
  kind: 'service' | 'job';
  project: string;
  state: EntryState;
  /** The supervising shim's pid (what stop ends). */
  pid: number | null;
  /** The project's own process (what the user knows), once the shim has started it. */
  childPid: number | null;
  startedAt: number | null;
  exitCode: number | null;
  /** The daemon holds the shim directly. False means it was adopted after a daemon restart. */
  owned: boolean;
  /** Identity (pid + start time + command line) was checked against the process table. */
  verified: boolean;
  muted: boolean;
  answers: string[];
  tail: string[];
  note?: string;
}

export interface ProjectView {
  name: string;
  dirName: string;
  dir: string;
  kind: 'dev-run' | 'scripts';
  reload: boolean;
  gitChanged: number;
  /** A solution of several programs: these projects start and stop with it. */
  members?: string[];
  /** The solution this program belongs to. */
  group?: string;
}

export interface GitView {
  branch: string;
  ahead: number;
  behind: number;
  total: number;
}

export interface RepoView {
  role: 'code' | 'business' | 'visuals' | 'website';
  path: string;
  /** null when the path does not exist. */
  git: GitView | null;
}

export interface StatusView {
  root: string;
  git: GitView;
  repos: RepoView[];
  projects: ProjectView[];
  entries: EntryView[];
  defaultProjects: string[];
  /** Started by `up` and when the console opens. */
  autoStart: string[];
  autoStartOnOpen: boolean;
  startOptions: Record<string, string[]>;
  daemon: { pid: number; startedAt: number; version: string };
}

export interface Request {
  id: number;
  method: string;
  params?: unknown;
}

export type Response =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

export type DaemonEvent =
  | { event: 'log'; name: string; lines: string[]; muted: boolean }
  | { event: 'state'; entry: EntryView }
  | { event: 'notice'; text: string };

export type Message = Response | DaemonEvent;

export function isEvent(m: Message): m is DaemonEvent {
  return typeof (m as DaemonEvent).event === 'string';
}

/** Newline-delimited JSON framing. */
export function createLineParser(onMessage: (m: Message) => void): (chunk: Buffer | string) => void {
  let buf = '';
  return (chunk) => {
    buf += chunk.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line) as Message);
      } catch {
        /* a malformed line is dropped; the connection stays up */
      }
    }
  };
}

export function encode(m: Message | Request): string {
  return JSON.stringify(m) + '\n';
}

export interface StartParams {
  project: string;
  extra: string[];
  answers?: string[];
  env?: Record<string, string | undefined>;
}

export interface TaskParams {
  project: string;
  task: string;
  extra: string[];
  env?: Record<string, string | undefined>;
}

export interface Described {
  tasks: string[];
  hasChoices: boolean;
  hasLinks: boolean;
}
