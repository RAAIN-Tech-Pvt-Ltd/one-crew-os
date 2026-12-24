/**
 * Setup as a conversation another interface can hold. The terminal calls `runSetup` with its own screen; the web page
 * calls it through this session, which turns each question into data (its text, its choices, its default) and waits
 * for an answer. It runs the same function with the same steps and the same saved answers, so a setup begun in one
 * interface can be carried on in the other, and no step exists in only one of them.
 */
import { dataHome } from './paths.ts';
import { Cancelled, runSetup } from './setup.ts';
import type { SetupIO, SetupOptions } from './setup.ts';
import { fileProgress } from './setup-progress.ts';

export type QuestionKind = 'choice' | 'yesno' | 'text';

export interface Question {
  /** Changes with every question, so a page can tell a new one from the one it already shows. */
  seq: number;
  /** The question's own key: the same one a scripted terminal run answers by. */
  key: string;
  /** What is asked, as the terminal shows it. */
  text: string;
  kind: QuestionKind;
  /** For a choice: the numbered options printed before the question. */
  options?: { value: string; label: string }[];
  /** What Enter takes, when the question says. */
  fallback?: string;
}

export type SetupStatus = 'idle' | 'running' | 'waiting' | 'done' | 'cancelled' | 'failed';

export interface SetupView {
  status: SetupStatus;
  /** Everything said and answered so far, in order. */
  lines: string[];
  question?: Question;
  /** The folder that was set up, once saved. */
  root?: string;
  error?: string;
}

const OPTION = /^\s{2,}(\d+)\)\s+(.*\S)\s*$/;

/** What a prompt asks, read from its words and from the numbered lines printed just before it. */
export function describeQuestion(text: string, key: string, printed: string[], seq: number): Question {
  const base = { seq, key, text: text.trim() };
  const choice = /Type a number from 1 to (\d+) \(Enter = (\d+)\)/.exec(text);
  if (choice) {
    const options: { value: string; label: string }[] = [];
    for (let i = printed.length - 1; i >= 0; i--) {
      const m = OPTION.exec(printed[i]!);
      if (!m) break;
      options.unshift({ value: m[1]!, label: m[2]! });
    }
    if (options.length) return { ...base, kind: 'choice', options, fallback: choice[2]! };
  }
  const yn = /\(y\/n, Enter = (yes|no)\)/.exec(text);
  if (yn) return { ...base, kind: 'yesno', fallback: yn[1] === 'yes' ? 'y' : 'n' };
  const dflt = /\(Enter = ([^)]*)\)/.exec(text)?.[1];
  return { ...base, kind: 'text', ...(dflt ? { fallback: dflt } : {}) };
}

export interface SetupSessionOptions {
  /** The workspace folder setup runs in. */
  root: string;
  /** Called after a setup saves, so a running service reads the new settings. */
  reload?: () => void;
  /** Test seam: the setup function. Absent runs the real one. */
  run?: typeof runSetup;
  /** Test seam: where unfinished answers are kept. Absent uses the onecrew data folder, shared with the terminal. */
  home?: string;
  /** Test seam: the rest of the setup IO (detection of agents, GitHub), as `runSetup` takes it. */
  io?: Partial<SetupIO>;
}

export class SetupSession {
  private status: SetupStatus = 'idle';
  private lines: string[] = [];
  private question: Question | undefined;
  private pending: { resolve: (a: string) => void; reject: (e: Error) => void } | undefined;
  private seq = 0;
  private root: string | undefined;
  private error: string | undefined;
  private waiters: (() => void)[] = [];
  private readonly o: SetupSessionOptions;
  constructor(o: SetupSessionOptions) { this.o = o; }

  view(): SetupView {
    return { status: this.status, lines: [...this.lines], ...(this.question ? { question: this.question } : {}), ...(this.root ? { root: this.root } : {}), ...(this.error ? { error: this.error } : {}) };
  }

  /** Begins a setup. Refused while one is running: it is answered or cancelled first. */
  start(opts: { scope?: 'repository' | 'company'; yes?: boolean } = {}): void {
    if (this.status === 'running' || this.status === 'waiting') throw new Error('setup is already running here; answer its question or cancel it first');
    this.lines = [];
    this.question = undefined;
    this.root = undefined;
    this.error = undefined;
    this.seq = 0;
    this.set('running');
    const so: SetupOptions = { cwd: this.o.root, yes: !!opts.yes, ...(opts.scope ? { scope: opts.scope } : {}) };
    // Nothing a person cannot do from a page is attempted: a program's own sign-in screen and an install that asks
    // questions both need a terminal, so setup is told they did not happen and says the command that does them.
    const io: SetupIO = {
      say: (t) => { this.lines.push(t); },
      ask: (q, key) => new Promise<string>((resolve, reject) => {
        this.question = describeQuestion(q, key, this.lines, ++this.seq);
        this.pending = { resolve, reject };
        this.set('waiting');
      }),
      ensure: async () => null,
      spawnInteractive: async () => 127,
      ...this.o.io,
    };
    // The answers of an unfinished setup are kept in the same place the terminal keeps them, so either can carry on.
    if (!opts.yes) io.progress = fileProgress(this.o.home ?? dataHome(), this.o.root);
    void (this.o.run ?? runSetup)(io, so).then((r) => {
      this.root = r?.root;
      this.question = undefined;
      if (r) { try { this.o.reload?.(); } catch { /* the settings are saved; a service reads them when it next starts */ } this.set('done'); } else this.set('cancelled');
    }, (e: unknown) => {
      this.question = undefined;
      if (e instanceof Cancelled) this.set('cancelled');
      else { this.error = (e as Error).message; this.set('failed'); }
    });
  }

  /** Answers the question being asked; empty takes its default, as Enter does. */
  answer(text: string, seq?: number): void {
    if (!this.pending || !this.question) throw new Error('setup is not asking anything right now');
    if (seq !== undefined && seq !== this.question.seq) throw new Error('that question has already been answered');
    const q = this.question;
    this.lines.push(`› ${q.text} ${text.trim() || '(Enter)'}`);
    const { resolve } = this.pending;
    this.pending = undefined;
    this.question = undefined;
    this.set('running');
    resolve(text);
  }

  /** Leaves setup. Nothing is saved before its last question, so nothing is lost; answers kept so far stay for a later run. */
  cancel(): void {
    if (!this.pending) {
      if (this.status === 'running') throw new Error('setup is working; try again in a moment');
      return;
    }
    const { reject } = this.pending;
    this.pending = undefined;
    this.question = undefined;
    // Leaving takes a moment to reach the setup function: until it has, setup is still working, not waiting.
    this.set('running');
    reject(new Cancelled());
  }

  /** Resolves when setup is waiting for an answer or has ended, or after `ms` while it is still working. */
  settled(ms = 25_000): Promise<SetupView> {
    return new Promise((resolve) => {
      const done = () => resolve(this.view());
      if (this.status !== 'running') return done();
      const timer = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== check); done(); }, ms);
      const check = () => { if (this.status !== 'running') { clearTimeout(timer); done(); } };
      this.waiters.push(check);
    });
  }

  private set(status: SetupStatus): void {
    this.status = status;
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) w();
    // A waiter that is still working re-registers itself on the next change.
    this.waiters.push(...waiting.filter(() => this.status === 'running'));
  }
}
