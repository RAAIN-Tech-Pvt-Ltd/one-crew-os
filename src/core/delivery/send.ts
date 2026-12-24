/**
 * Sending one message from this workspace, and the real ways each kind of target is reached. Kept apart from the
 * `deliver` command (cli.ts), whose `answers` step records answers through the role service, so the role service can
 * send without depending on itself.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { dataHome, workspacePaths } from '../paths.ts';
import { RoleStore } from '../roles/store.ts';
import { desktopCommand } from '../schedule/notify.ts';
import { workspaceScopes } from '../company/scopes.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { closeIssue, sendIssue } from './github.ts';
import { sendPushNote } from './push.ts';
import { sendEmail, sendSlack } from './channels.ts';
import { sendDiscord, sendTeams, sendTelegram, sendWhatsapp } from './chat.ts';
import { config, deliver, type Message, type Seams, type Target } from './router.ts';

export const deliveryDir = (root: string, home?: string): string => join(workspacePaths(root, home).dir, 'delivery');

export function realSeams(root: string, home?: string, api: GitHubApi = ghApi): Seams {
  const store = new RoleStore(root, home);
  return {
    send(target: Target, text: string, at: string, m?: Message, known?: string) {
      if (target.kind === 'github-issue') {
        if (!m) throw new Error('a github-issue target sends one message at a time');
        return sendIssue(api, target, m, text, known);
      }
      if (target.kind === 'push') { sendPushNote(target, m, text, home ?? dataHome()); return; }
      if (target.kind === 'slack') { sendSlack(target, text); return; }
      if (target.kind === 'email') { sendEmail(target, m, text); return; }
      if (target.kind === 'teams') { sendTeams(target, text); return; }
      if (target.kind === 'discord') { sendDiscord(target, text); return; }
      if (target.kind === 'telegram') { sendTelegram(target, text); return; }
      if (target.kind === 'whatsapp') { sendWhatsapp(target, m, text); return; }
      if (target.kind === 'file') {
        const f = join(at, target.path!);
        mkdirSync(dirname(f), { recursive: true });
        appendFileSync(f, `${new Date().toISOString()} ${text}\n`);
        return;
      }
      if (target.kind === 'desktop') {
        const [bin, ...rest] = desktopCommand('OneCrew OS', text.split('\n')[0]!);
        const r = spawnSync(bin!, rest, { stdio: 'ignore', windowsHide: true, timeout: 12_000 });
        if (r.error) throw r.error;
        return;
      }
      throw new Error(`${target.kind} targets are not built yet`);
    },
    close(target: Target, ref: string, why: string) { if (target.kind === 'github-issue') closeIssue(api, ref, why); },
    isOpen(item: string) {
      const it = store.items().find((i) => i.id === item);
      return !it || ['open', 'approving', 'failed'].includes(it.status);
    },
  };
}

/** Delivers one message from this workspace; a failure to deliver never fails the job or role that caused it. */
export function send(root: string, m: Omit<Message, 'scopes'>, o: { home?: string; seams?: Seams; now?: number } = {}): string[] {
  try {
    const c = config(root);
    if (!c.rules.length) return [];
    return deliver(root, deliveryDir(root, o.home), { ...m, scopes: workspaceScopes(root) }, o.seams ?? realSeams(root, o.home), o.now, c);
  } catch {
    return [];
  }
}
