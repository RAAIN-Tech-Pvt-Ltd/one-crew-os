/**
 * Plans and posts, through the storage port: SQLite on this computer unless `.onecrew/social.json` names another. Every
 * change reads and writes inside one transaction, so two ticks never draft or publish the same post twice. Media files
 * and the approval trail are files beside it.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { workspacePaths } from '../paths.ts';
import { openStorage, type Json, type Storage } from '../storage/index.ts';
import { socialSettings } from './settings.ts';
import { NeedsPerson, type Account, type Plan, type Post } from './types.ts';

export const socialDir = (root: string, home?: string): string => join(workspacePaths(root, home).dir, 'social');

interface Meta { nextPlan: number; nextPost: number; paused: boolean }

export class SocialStore {
  readonly dir: string;
  private readonly db: Storage;
  constructor(root: string, home?: string) {
    this.dir = socialDir(root, home);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.db = openStorage(socialSettings(root).storage ?? 'sqlite', this.dir);
  }

  /** Where the media of posts are kept, each named by its hash. */
  get mediaDir(): string { const d = join(this.dir, 'media'); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; }
  /** The hash-chained record of every approval, change and rejection. */
  get trail(): string { return join(this.dir, 'approvals.jsonl'); }

  private meta(): Meta { return { nextPlan: 1, nextPost: 1, paused: false, ...((this.db.get('social', 'meta') as Partial<Meta> | undefined) ?? {}) }; }
  private saveMeta(m: Meta): void { this.db.put('social', 'meta', m as unknown as Json); }

  /** Every scheduled publish stops while this is on; drafts and approvals go on. */
  get paused(): boolean { return this.meta().paused; }
  set paused(on: boolean) { this.db.transaction(() => this.saveMeta({ ...this.meta(), paused: on })); }

  plans(): Plan[] { return this.db.keys('social-plans').map((k) => this.db.get('social-plans', k) as unknown as Plan); }
  plan(id: string): Plan {
    const p = /^SP-\d+$/.test(id) ? (this.db.get('social-plans', id) as unknown as Plan | undefined) : undefined;
    if (!p) throw new Error(`no post plan ${id}; onecrew social plan list shows them`);
    return p;
  }
  addPlan(p: Omit<Plan, 'id'>): Plan {
    return this.db.transaction(() => {
      const m = this.meta();
      const plan: Plan = { id: `SP-${m.nextPlan}`, ...p };
      this.saveMeta({ ...m, nextPlan: m.nextPlan + 1 });
      this.db.put('social-plans', plan.id, plan as unknown as Json);
      return plan;
    });
  }
  changePlan(id: string, change: (p: Plan) => Plan): Plan {
    return this.db.transaction(() => { const next = change(this.plan(id)); this.db.put('social-plans', id, next as unknown as Json); return next; });
  }
  removePlan(id: string): void { this.db.transaction(() => { this.plan(id); this.db.delete('social-plans', id); }); }

  posts(): Post[] { return this.db.keys('social-posts').map((k) => this.db.get('social-posts', k) as unknown as Post).sort((a, b) => a.slot - b.slot || a.createdAt - b.createdAt); }
  post(id: string): Post {
    const p = /^P-\d+$/.test(id) ? (this.db.get('social-posts', id) as unknown as Post | undefined) : undefined;
    if (!p) throw new Error(`no post ${id}; onecrew social list shows them`);
    return p;
  }
  /** One post for one slot of a plan, or null when the slot already has one: the check and the write are one step. */
  addPost(plan: Plan, slot: number, now: number): Post | null {
    return this.db.transaction(() => {
      const fresh = this.plan(plan.id);
      if (fresh.lastSlot !== undefined && slot <= fresh.lastSlot) return null;
      const m = this.meta();
      const post: Post = { id: `P-${m.nextPost}`, plan: plan.id, topic: plan.topic, accounts: plan.accounts, slot, state: 'drafting', versions: [], approvals: [], results: [], createdAt: now, history: [{ at: now, what: 'planned' }] };
      this.saveMeta({ ...m, nextPost: m.nextPost + 1 });
      this.db.put('social-plans', plan.id, { ...fresh, lastSlot: slot } as unknown as Json);
      this.db.put('social-posts', post.id, post as unknown as Json);
      return post;
    });
  }
  /** Changes one post. `change` sees it as it is now and may throw to leave it alone; `what` goes in its history. */
  changePost(id: string, change: (p: Post) => Post, now: number, what?: string): Post {
    return this.db.transaction(() => {
      const next = change(this.post(id));
      if (what) next.history = [...next.history, { at: now, what }];
      this.db.put('social-posts', id, next as unknown as Json);
      return next;
    });
  }
  /** Takes a post to work on, unless another tick has it. A tick that died gives it back when its time is over. */
  take(id: string, now: number, minutes: number): boolean {
    return this.db.transaction(() => {
      const p = this.post(id);
      if ((p.busyUntil ?? 0) > now) return false;
      this.db.put('social-posts', id, { ...p, busyUntil: now + minutes * 60_000 } as unknown as Json);
      return true;
    });
  }
  release(id: string): void { this.db.transaction(() => { const { busyUntil: _, ...p } = this.post(id); this.db.put('social-posts', id, p as unknown as Json); }); }

  accounts(): Account[] { return this.db.keys('social-accounts').map((k) => this.db.get('social-accounts', k) as unknown as Account); }
  account(id: string): Account {
    const a = this.accounts().find((x) => x.id === id);
    if (!a) throw new NeedsPerson(`${id} is not connected; connect it with: onecrew social accounts connect ${id}`);
    return a;
  }
  /** A key has no colon, so it is a dot here; the platform comes first either way. */
  putAccount(a: Account): void { this.db.put('social-accounts', a.id.replace(':', '.'), a as unknown as Json); }
  changeAccount(id: string, change: (a: Account) => Account): Account { return this.db.transaction(() => { const next = change(this.account(id)); this.putAccount(next); return next; }); }
  removeAccount(id: string): void { this.db.delete('social-accounts', id.replace(':', '.')); }
  /** Takes an account to renew it, unless another process has it. One that died gives it back after a minute. */
  takeAccount(id: string, by: string, now: number): boolean {
    return this.db.transaction(() => { const a = this.account(id); if (a.busy && a.busy.until > now) return false; this.putAccount({ ...a, busy: { by, until: now + 60_000 } }); return true; });
  }
  releaseAccount(id: string, by: string): void { this.db.transaction(() => { const { busy, ...a } = this.account(id); if (busy?.by === by) this.putAccount(a); }); }
  close(): void { this.db.close(); }
}
