/**
 * Go or no-go: what is known about a version when a person decides, each line with its evidence. The decision stays the
 * person's; what stands against it is named, and going on anyway is recorded with the reason.
 */
import { originRepo } from '../hub/report.ts';
import { QA_ROLE, record as recordFinding } from '../qa/propose.ts';
import { RoleStore } from '../roles/store.ts';
import * as f from './flow.ts';

export interface Reason { what: string; ok: boolean; detail: string; /** Stands against a go; the rest is only said. */ blocks: boolean }
export interface Verdict { go: boolean; reasons: Reason[] }

const SERIOUS = ['high', 'critical'];

export function verdict(root: string, r: f.Release, workspace: string = root): Verdict {
  const s = f.standing(r), reasons: Reason[] = [];
  const say = (what: string, ok: boolean, detail: string, blocks = !ok): void => { reasons.push({ what, ok, detail, blocks: blocks && !ok }); };
  const test = [...r.events].reverse().find((e) => e.what === 'tested' || e.what === 'test-failed');
  say('Tests on the candidate', s.tested, s.tested ? test?.note ?? 'passed' : test ? test.note ?? 'failed' : 'not run yet');
  for (const env of f.config(root).environments.filter((e) => !f.needsApproval(e))) {
    const e = f.live(r, env.name);
    say(`Works on ${env.name}`, e?.what === 'smoked', !e ? 'not deployed there yet' : e.what === 'smoked' ? e.note ?? 'checked' : e.what === 'deployed' ? 'deployed, not checked yet' : `${e.what.replace('-', ' ')}${e.note ? `: ${e.note}` : ''}`);
  }
  const open = new RoleStore(workspace).findings().filter((x) => x.role === QA_ROLE.name && !x.kind.startsWith('script ') && !['done', 'dismissed'].includes(x.status));
  // What is broken where people are is fixed by releasing, so it cannot stand against the release that fixes it.
  const live = f.config(root).environments.filter(f.needsApproval).map((e) => e.name);
  const bad = open.filter((x) => SERIOUS.includes(x.severity) && !live.some((n) => x.subject.endsWith(` ${n}`)));
  const named = (xs: typeof open): string => `${xs.slice(0, 3).map((x) => `${x.title}${x.output ? ` (${x.output.ref})` : ''}`).join('; ')}${xs.length > 3 ? ` and ${xs.length - 3} more` : ''}`;
  say('No serious bug is open', !bad.length, bad.length ? named(bad) : open.length ? `${open.length} smaller ${open.length === 1 ? 'one is' : 'ones are'} open: ${named(open)}` : 'none is open');
  return { go: reasons.every((x) => !x.blocks), reasons };
}

/**
 * A step of the release that failed is a bug like any other: counted once, in the Inbox, with an issue ready to file. The
 * cases that failed in it are findings of their own, so this is for the project's own commands. A pass closes it.
 */
export function keepStep(workspace: string, r: f.Release, o: { step: string; ok: boolean; command: string; output: string; commit?: string; now: number }): void {
  const store = new RoleStore(workspace), subject = `release step ${o.step}`;
  if (o.ok) {
    const s = store.load(), gone = s.findings.filter((x) => x.role === QA_ROLE.name && x.subject === subject && !['done', 'dismissed'].includes(x.status));
    if (!gone.length) return;
    for (const x of gone) {
      x.status = 'done';
      x.history.push({ at: o.now, change: `passed for ${r.version}` });
      for (const i of s.items) if (i.findingId === x.id && (i.status === 'open' || i.status === 'failed')) Object.assign(i, { status: 'read', result: `passed for ${r.version}`, updatedAt: o.now });
    }
    store.save(s);
    return;
  }
  const repo = originRepo(workspace), title = `Release ${r.version}: ${o.step} fails`, said = f.shown(o.output);
  const where = `\`${o.command}\` failed for ${r.kind} ${r.version}${o.commit ? ` at commit ${o.commit.slice(0, 9)}` : ''}.`;
  recordFinding(store, {
    subject, kind: 'command', title, detail: where, severity: 'high', confidence: 1, evidence: [{ source: 'release', ref: `${r.version} ${o.step}` }],
    ...(repo ? { proposal: { output: 'github-issue' as const, repo, title, sections: {
      Summary: where, 'Steps to reproduce': `1. Check out ${o.commit?.slice(0, 9) ?? 'the candidate'}\n2. Run \`${o.command}\``, 'Expected behavior': 'It passes.', 'Actual behavior': said ? `\`\`\`text\n${said}\n\`\`\`` : 'It failed and said nothing.',
      Environment: o.step, 'Acceptance criteria': `- [ ] \`${o.command}\` passes`,
    } } } : {}),
  }, o.now, 'release');
}
