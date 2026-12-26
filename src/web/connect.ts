/**
 * Connecting a service from the web page of a company server: the page asks for an address, the person signs in there, and
 * the service sends them back here with a code. A way back is good once, for a quarter of an hour, and only in the
 * browser session that left through it, so nobody can have someone else finish a sign-in they began.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Resolved } from '../core/company/people.ts';
import { createAt, dropServer, findInstallation, forgetApp, installAt, manifest, ORG, personAt, personToken, readApp, takeApp, whoIs, type GitHubKeeper } from '../core/host/github-app.ts';
import { googleAt, keepApp, orgApp, slackAppAt, slackAt, slackState, takeGoogle, takeSlack } from '../core/host/org-services.ts';
import type { Http } from '../core/hub/signin.ts';

export const KINDS = ['github', 'google', 'slack', 'my-github'] as const;
export type Kind = (typeof KINDS)[number];
/** Where to send the browser. With `post`, as a form: GitHub takes the description of an app only that way. */
export interface Leave { said?: string; url: string; post?: Record<string, string> }
export interface Back { to: string }

export interface DeskOptions {
  root: string; home: string; origin: string; keeper: GitHubKeeper; http?: Http; now?: () => number;
  company: () => string;
  /** Whether this person may run jobs of their own here; throws with the reason when not. */
  mayConnect: (id: string) => void;
  /** After something was connected: what is cached is read again, and the records are saved. */
  changed: (who: Resolved, said: string) => void;
}

const LIVE_MS = 15 * 60_000;
interface Out { kind: Kind; session: string; at: number; verifier: string; folder?: string }

export class ConnectDesk {
  private readonly o: DeskOptions;
  private readonly out = new Map<string, Out>();
  /** What the last way back ended with, for the page the person lands on; kept here so that an address cannot say it. */
  private readonly notes = new Map<string, { ok: boolean; text: string; at: number }>();
  constructor(o: DeskOptions) { this.o = o; }
  private now(): number { return (this.o.now ?? Date.now)(); }

  note(who: string): { ok: boolean; text: string } | undefined { const n = this.notes.get(who); return n && this.now() - n.at < LIVE_MS ? { ok: n.ok, text: n.text } : undefined; }

  /** What is connected and what a page needs to offer the rest. No secret is in it. */
  view(): object {
    const a = readApp(this.o.home), slack = slackState(this.o.root);
    return {
      github: a ? { owner: a.owner, app: a.slug, installed: a.installation !== undefined, ...(this.o.keeper.problem ? { problem: this.o.keeper.problem } : {}) } : null,
      google: { clientId: orgApp(this.o.home, 'google')?.clientId ?? null, back: `${this.o.origin}/connect/google` },
      slack: { clientId: orgApp(this.o.home, 'slack')?.clientId ?? null, make: slackAppAt(this.o.origin, this.o.company()), ...(slack ? { team: slack.team ?? 'a workspace', by: slack.by } : {}) },
    };
  }

  start(kind: string, who: Resolved, session: string, b: Record<string, unknown>): Leave {
    const id = who.employee.id;
    this.notes.delete(id);
    for (const [k, v] of this.out) if (this.now() - v.at > LIVE_MS || (v.session === session && v.kind === kind)) this.out.delete(k);
    const state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url');
    const leave = (l: Leave, more: Partial<Out> = {}): Leave => { this.out.set(state, { kind: kind as Kind, session, at: this.now(), verifier, ...more }); return { said: 'Opening the page where you allow it', ...l }; };
    if (kind === 'github') {
      const app = readApp(this.o.home);
      // Made and not installed, or installed before: GitHub's page for choosing the repositories is what is left.
      if (app) return { url: installAt(app) };
      const org = String(b.org ?? '').trim().replace(/^@/, '');
      if (!ORG.test(org)) throw new Error('type the name of your GitHub organization, as in github.com/<name>');
      return leave({ url: createAt(org, state), post: { manifest: JSON.stringify(manifest(this.o.origin, this.o.company() || org)) } });
    }
    if (kind === 'my-github') {
      this.o.mayConnect(id);
      const app = readApp(this.o.home);
      if (!app) throw new Error('the company\'s GitHub is not connected through an app yet');
      return leave({ url: personAt(app, this.o.origin, state, createHash('sha256').update(verifier).digest('base64url')) });
    }
    if (kind === 'google') {
      const app = keepApp(this.o.home, 'google', b.clientId, b.clientSecret);
      return leave({ url: googleAt(app, this.o.origin, state) }, { folder: String(b.folder ?? '').trim() });
    }
    if (kind === 'slack') return leave({ url: slackAt(keepApp(this.o.home, 'slack', b.clientId, b.clientSecret), this.o.origin, state) });
    throw new Error(`nothing is connected as '${kind.slice(0, 30)}'`);
  }

  /** The browser is back at `/connect/<what>`. Answers where to go next. */
  async back(what: string, q: URLSearchParams, who: Resolved, session: string, manages: boolean): Promise<Back> {
    const id = who.employee.id, code = q.get('code') ?? '', http = this.o.http;
    const page = what === 'person' ? '/app/connections' : what === 'slack' ? '/app/connections?tab=company&part=chat' : '/app/connections?tab=company';
    try {
      if (what === 'installed') {
        if (!manages) throw new Error('only a company owner or system administrator connects the company\'s GitHub');
        const a = await findInstallation(this.o.home, http, this.now());
        await this.o.keeper.renew(true);
        return this.done(who, page, `GitHub is connected: ${a.owner}, through your company's own app.`);
      }
      const state = q.get('state') ?? '', left = this.out.get(state);
      this.out.delete(state);
      const kinds: Record<string, Kind> = { github: 'github', person: 'my-github', google: 'google', slack: 'slack' };
      if (!left || left.session !== session || left.kind !== kinds[what] || this.now() - left.at > LIVE_MS) throw new Error('That sign-in is no longer open. Press Connect again.');
      if (what !== 'person' && !manages) throw new Error('only a company owner or system administrator connects the company\'s services');
      if (q.get('error')) throw new Error(refusal(q.get('error')!));
      if (what === 'github') return { to: installAt(await takeApp(this.o.home, code, http)) };
      if (what === 'google') return this.done(who, page, await takeGoogle(this.o.root, this.o.home, this.o.origin, code, left.folder ?? '', http, undefined, id));
      if (what === 'slack') return this.done(who, page, await takeSlack(this.o.root, this.o.home, this.o.origin, code, id, http));
      this.o.mayConnect(id);
      const t = await personToken(readApp(this.o.home)!, this.o.origin, code, left.verifier, http, this.now()), is = await whoIs(t.token, http);
      if (is.id !== who.employee.githubId) throw new Error(`You signed in to GitHub as ${is.login}, and here you are ${who.employee.login}. Sign out on GitHub, or use another browser window, and connect again.`);
      this.o.keeper.keepPerson(id, t);
      return this.done(who, page, `GitHub is connected as ${is.login}.`);
    } catch (e) {
      this.notes.set(id, { ok: false, text: (e as Error).message, at: this.now() });
      return { to: page };
    }
  }

  private done(who: Resolved, to: string, text: string): Back {
    this.o.changed(who, text);
    this.notes.set(who.employee.id, { ok: true, text, at: this.now() });
    return { to };
  }

  /** The server stops being the app. The app itself is on GitHub, where only an owner can delete it. */
  forgetGitHub(): string {
    const a = readApp(this.o.home);
    forgetApp(this.o.home);
    if (a) dropServer(a.slug);
    return a ? `The server no longer uses the app. To delete it, open https://github.com/organizations/${a.owner}/settings/apps/${a.slug}/advanced` : 'No app was connected.';
  }
}

const refusal = (error: string): string => (error === 'access_denied' ? 'It was refused on the other page, so nothing was connected.'
  : error === 'admin_policy_enforced' ? 'Your Google Workspace administrator does not allow this app yet: they add its client ID under Security, API controls.'
    : `The other page stopped the sign-in (${error.replace(/[^\w .-]/g, '').slice(0, 80)}).`);
