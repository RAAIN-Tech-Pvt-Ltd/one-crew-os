/** A workspace with a few documents and a store of posts, for the tests of company posts. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { addEmployee } from '../../src/core/company/people.ts';
import { planFrom, type PlanInput } from '../../src/core/social/plans.ts';
import { SocialStore } from '../../src/core/social/store.ts';
import type { Deps } from '../../src/core/social/tick.ts';

export const at = (text: string): number => new Date(`${text.replace(' ', 'T')}:00`).getTime();
/** The answer of a model: one text for every account, or one per account. */
export const answer = (accounts: readonly string[], text: string | ((account: string) => string), o: { facts?: number[]; title?: string; alt?: string } = {}): string =>
  JSON.stringify({ posts: accounts.map((account) => ({ account, text: typeof text === 'string' ? text : text(account), title: o.title ?? 'A title' })), facts: o.facts ?? [1], alt: o.alt ?? 'The export screen' });

export function workspace(files: Record<string, string | Buffer> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'posts-')), home = mkdtempSync(join(tmpdir(), 'posts-home-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  for (const [path, text] of Object.entries({ 'docs/export.md': '# The new export\n\nExports now finish in seconds. Read more at https://acme.dev/export.\n', ...files })) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
  return { root, home };
}

/** A workspace with one plan for 2027-01-10 09:00 and the clock inside its lead time. `replies` are the model's answers in turn. */
export function social(o: { files?: Record<string, string | Buffer>; plan?: Partial<PlanInput>; replies?: string[]; status?: (url: string) => number } = {}) {
  const { root, home } = workspace(o.files);
  const store = new SocialStore(root, home);
  let now = at('2027-01-09 10:00');
  const accounts = o.plan?.accounts ?? ['x:acme', 'linkedin:acme'];
  const plan = store.addPlan(planFrom(root, { topic: 'The new export', sources: [{ kind: 'document', path: 'docs/export.md' }], accounts, at: 'once 2027-01-10 09:00', ...o.plan }, at('2027-01-01 08:00')));
  const prompts: string[] = [];
  const replies = o.replies ?? [answer(accounts, 'Exports now finish in seconds.')];
  const deps: Deps = {
    root, store, home, now: () => now,
    writer: () => async (prompt) => { prompts.push(prompt); return replies[Math.min(prompts.length, replies.length) - 1]!; },
    probe: async (url) => o.status?.(url) ?? 200,
  };
  return { root, home, store, plan, accounts, prompts, deps, set: (t: string | number) => { now = typeof t === 'number' ? t : at(t); }, now: () => now };
}

/** People for a company: one owner, a marketing lead, an engineering lead, an employee and an auditor. */
export function people(root: string): void {
  const add = (id: string, n: number, department: string, authority: 'company_owner' | 'department_lead' | 'employee' | 'auditor'): void => { addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.dev`, department, position: 'x', authority }); };
  add('olive', 1, 'Management', 'company_owner'); add('maya', 2, 'Marketing', 'department_lead'); add('eng', 3, 'Engineering', 'department_lead'); add('sam', 4, 'Marketing', 'employee'); add('audrey', 5, 'Finance', 'auditor');
}
