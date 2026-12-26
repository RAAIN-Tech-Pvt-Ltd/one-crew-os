/**
 * Setup as a conversation another interface can hold. The terminal calls `runSetup` with its own screen; the web page
 * calls it through this session, which turns each question into data (its text, its choices, its default) and waits
 * for an answer. It runs the same function with the same steps and the same saved answers, so a setup begun in one
 * interface can be carried on in the other, and no step exists in only one of them.
 */
import { isSetUp } from './workspace.ts';
import { dataHome } from './paths.ts';
import { Cancelled, runSetup } from './setup.ts';
import type { SetupIO, SetupOptions } from './setup.ts';
import { fileProgress } from './setup-progress.ts';
import { PARTS, runCompanySetup, type CompanySetupIO } from './company/setup.ts';
import type { SetupEvent, SetupForm, SetupState } from './setup-show.ts';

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
  /** The question as a form, when setup gives one: plain words, and what may be answered. */
  form?: SetupForm;
  /** What setup said about the answer just given, when it asks the same again. */
  problem?: string;
}

/** One part of what is being set up: where it stands, what it came to, and what else changes it. */
export interface PartView { title: string; state: SetupState | 'now' | 'later'; note?: string; command?: string; page?: { path: string; label: string } }

export type SetupScope = 'repository' | 'company' | 'company-os';
export type SetupStatus = 'idle' | 'running' | 'waiting' | 'done' | 'cancelled' | 'failed';

export interface SetupView {
  status: SetupStatus;
  /** Everything said and answered so far, in order. */
  lines: string[];
  question?: Question;
  /** The parts in order, while one is being set up and after it ended. */
  parts: PartView[];
  why?: string;
  /** Each part is saved by itself, or nothing before the last step, where going back is possible. */
  saves: 'each' | 'end';
  /** What can be begun here: the repository and everything are for a computer. */
  offers: SetupScope[];
  /** This repository was set up already, here or in a terminal. */
  isSetUp: boolean;
  /** The folder that was set up, once saved. */
  root?: string;
  error?: string;
}

const OPTION = /^\s{2,}(\d+)\)\s+(.*\S)\s*$/;

/** What a prompt asks, read from its words and from the numbered lines printed just before it. */
export function describeQuestion(text: string, key: string, printed: string[], seq: number, form?: SetupForm): Question {
  const base = { seq, key, text: text.trim(), ...(form ? { form } : {}) };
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
  /** On a company server only the company is set up, by the person who began it. Read when a setup starts. */
  hosted?: () => Partial<CompanySetupIO>;
  /** After the company's parts ended or were left, since each was saved by itself; the lines are said. */
  companySaved?: () => string[];
}

const ended = (e: Extract<SetupEvent, { ended: number }>): Omit<PartView, 'title'> => ({ state: e.state, note: e.note, ...(e.command ? { command: e.command } : {}), ...(e.page ? { page: e.page } : {}) });

export class SetupSession {
  private status: SetupStatus = 'idle';
  private lines: string[] = [];
  private question: Question | undefined;
  private pending: { resolve: (a: string) => void; reject: (e: Error) => void } | undefined;
  private seq = 0;
  private root: string | undefined;
  private error: string | undefined;
  private parts: PartView[] = [];
  private why = '';
  private saves: 'each' | 'end' = 'end';
  private answered: { key: string; line: number } | undefined;
  private waiters: (() => void)[] = [];
  private readonly o: SetupSessionOptions;
  constructor(o: SetupSessionOptions) { this.o = o; }

  view(): SetupView {
    return { status: this.status, lines: [...this.lines], parts: this.parts.map((p) => ({ ...p })), saves: this.saves, offers: this.o.hosted ? ['company-os'] : ['repository', 'company-os', 'company'], isSetUp: Boolean(this.o.hosted) || isSetUp(this.o.root, this.o.home ?? dataHome()), ...(this.why ? { why: this.why } : {}), ...(this.question ? { question: this.question } : {}), ...(this.root ? { root: this.root } : {}), ...(this.error ? { error: this.error } : {}) };
  }

  /** Where each of the company's parts stands. It only reads; GitHub is asked who is signed in. */
  async overview(): Promise<PartView[]> {
    const parts: PartView[] = PARTS.map((title) => ({ title, state: 'left' }));
    await runCompanySetup({ say: () => undefined, ask: async () => '', ...this.companyIO(), show: (e) => { if ('ended' in e) parts[e.ended - 1] = { title: PARTS[e.ended - 1]!, ...ended(e) }; } }, { root: this.o.root, yes: true });
    return parts;
  }
  private companyIO(): Partial<CompanySetupIO> { return this.o.hosted ? { hosted: true, ...this.o.hosted() } : { ...this.o.io?.company }; }

  private show(e: SetupEvent): void {
    if ('ended' in e) { this.parts[e.ended - 1] = { title: this.parts[e.ended - 1]?.title ?? '', ...ended(e) }; return; }
    this.why = e.why;
    this.saves = e.saves;
    // Going back starts the questions again, so what comes after the part being asked is open again.
    this.parts = e.titles.map((title, i) => {
      const had = this.parts[i]?.title === title ? this.parts[i] : undefined;
      if (i + 1 === e.part) return { title, state: 'now' };
      if (e.saves === 'each') return had && had.state !== 'now' ? had : { title, state: 'later' };
      return { title, state: i + 1 < e.part ? 'set' : 'later' };
    });
  }

  /** Begins a setup. Refused while one is running: it is answered or cancelled first. */
  start(opts: { scope?: SetupScope; part?: number; yes?: boolean } = {}): void {
    if (this.status === 'running' || this.status === 'waiting') throw new Error('setup is already running here; answer its question or cancel it first');
    this.lines = [];
    this.question = undefined;
    this.root = undefined;
    this.error = undefined;
    this.seq = 0;
    this.parts = [];
    this.why = '';
    this.answered = undefined;
    this.set('running');
    const scope = this.o.hosted ? 'company-os' : opts.scope;
    const so: SetupOptions = { cwd: this.o.root, yes: !!opts.yes, ...(scope && scope !== 'company-os' ? { scope } : {}) };
    // Nothing a person cannot do from a page is attempted: a program's own sign-in screen and an install that asks
    // questions both need a terminal, so setup is told they did not happen and says the command that does them.
    const io: SetupIO = {
      say: (t) => { this.lines.push(t); },
      show: (e) => this.show(e),
      ask: (q, key, form) => new Promise<string>((resolve, reject) => {
        const problem = this.answered?.key === key ? this.lines.slice(this.answered.line).map((l) => l.trim()).filter((l) => l && !OPTION.test(`  ${l}`)).join(' ') : '';
        this.question = { ...describeQuestion(q, key, this.lines, ++this.seq, form), ...(problem ? { problem } : {}) };
        this.pending = { resolve, reject };
        this.set('waiting');
      }),
      ensure: async () => null,
      spawnInteractive: async () => 127,
      ...this.o.io,
    };
    // The answers of an unfinished setup are kept in the same place the terminal keeps them, so either can carry on.
    if (!opts.yes && scope !== 'company-os') io.progress = fileProgress(this.o.home ?? dataHome(), this.o.root);
    const run = scope === 'company-os' ? () => this.company(io, opts.part) : () => (this.o.run ?? runSetup)(io, so);
    void run().then((r) => {
      this.root = r?.root;
      this.question = undefined;
      if (r) { try { if (scope !== 'company-os') this.o.reload?.(); } catch { /* the settings are saved; a service reads them when it next starts */ } this.set('done'); } else this.set('cancelled');
    }, (e: unknown) => {
      this.question = undefined;
      if (e instanceof Cancelled) this.set('cancelled');
      else { this.error = (e as Error).message; this.set('failed'); }
    });
  }

  private async company(io: SetupIO, part?: number): Promise<{ root: string }> {
    if (part !== undefined && !(Number.isInteger(part) && part >= 1 && part <= PARTS.length)) throw new Error(`the company has parts 1 to ${PARTS.length}`);
    try {
      await runCompanySetup({ say: io.say, ask: io.ask, ...this.companyIO(), show: (e) => this.show(e) }, { root: this.o.root, yes: false, ...(part ? { only: part } : {}) });
    } finally { for (const line of this.o.companySaved?.() ?? []) this.lines.push(line); }
    return { root: this.o.root };
  }

  /** Answers the question being asked; empty takes its default, as Enter does. */
  answer(text: string, seq?: number): void {
    if (!this.pending || !this.question) throw new Error('setup is not asking anything right now');
    if (seq !== undefined && seq !== this.question.seq) throw new Error('that question has already been answered');
    const q = this.question;
    this.lines.push(`› ${q.text} ${text.trim() || '(Enter)'}`);
    this.answered = { key: q.key, line: this.lines.length };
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
