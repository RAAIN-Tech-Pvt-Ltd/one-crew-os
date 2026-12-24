/** `onecrew rules ...`: personal rules kept outside every repository (issue 221). */
import { ACCOUNT_IDS } from '../agents/list.ts';
import { PaneStore } from './sessions.ts';
import {
  addRule, changeSet, settleBranches, DIMENSIONS, editRule, expireRule, expiryOf, isExpired, removeRule, ruleSets, rules, rulesBlock, rulesFor,
  RULES_LIMIT, sessionKey, switchRule, targetRule, targetsLine, type Receiver, type Targets,
  type Rule,
} from './rules.ts';
import { branchEndOf } from './branch-end.ts';

export const RULES_HELP = `onecrew rules add "<text>" [--agent a,b] [--account x,y] [--repo [path,...]] [--session s1,s2] [--set name] [--until YYYY-MM-DD|--for 3d|--until-branch-merged [branch]]   a rule of yours, kept outside every repository
  --until-branch-merged ends it once the branch (this one if none is named) is merged into the main line or deleted, as git on this computer sees it.
  With no target it reaches every session. Values within one target are alternatives; different targets must all match. --repo alone means this repository; --session names sessions of this repository.
onecrew rules list   every rule: on or off, expired, its targets and sets
onecrew rules show [<session>] [--agent a] [--account x] [--repo path]   the exact text a session receives, with the source of each line and its size
onecrew rules on|off|remove <id>   onecrew rules edit <id> "<text>"   onecrew rules until <id> <YYYY-MM-DD|3d|branch-merged [branch]|none>
onecrew rules target <id> [--agent ...] [--account ...] [--repo ...] [--session ...]   replace who receives it (no target: everyone)
onecrew rules set list   onecrew rules set on|off <name>   onecrew rules set add|drop <name> <id>   onecrew rules set target <name> [targets]
Rules are told to sessions started in OneCrew (the deck, the web and agent runs), apart from the shared context. The repository's own rules and checks come first, and a personal rule never loosens a protection or an approval.`;

/** Where each provider can receive rules today; a launch option is used only once a run has verified it. */
export const DELIVERY_NOTE = 'Told to sessions started in OneCrew, for every provider. Not passed to `onecrew agent start` or to sessions started outside OneCrew: no provider\'s launch option has been verified yet.';

const VALUED = new Set(['--agent', '--account', '--session', '--set', '--until', '--for']);

/** The targets named on the command line; `--repo` with no value is the repository the command runs in. */
function targetsOf(args: string[], root: string): Targets {
  const t: Targets = {};
  const list = (v: string | undefined): string[] => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const next = args[i + 1];
    if (a === '--repo') { const v = next && !next.startsWith('--') ? (i++, list(next)) : [root]; t.repo = [...(t.repo ?? []), ...v]; continue; }
    const dim: 'agent' | 'account' | 'session' | undefined = a === '--agent' ? 'agent' : a === '--account' ? 'account' : a === '--session' ? 'session' : undefined;
    if (!dim) continue;
    if (!next || next.startsWith('--')) throw new Error(`${a} takes one or more values, separated by commas`);
    i++;
    const v = list(next);
    if (dim === 'agent') for (const x of v) if (!(ACCOUNT_IDS as readonly string[]).includes(x)) throw new Error(`'${x}' is not an agent OneCrew starts sessions with: ${ACCOUNT_IDS.join(', ')}`);
    t[dim] = [...(t[dim] ?? []), ...(dim === 'session' ? v.map((s) => sessionKey(root, s)) : v)];
  }
  return t;
}

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 && a[i + 1] && !a[i + 1]!.startsWith('--') ? a[i + 1] : undefined; };
const words = (a: string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--repo' || a[i] === '--until-branch-merged') { if (a[i + 1] && !a[i + 1]!.startsWith('--')) i++; continue; }
    if (VALUED.has(a[i]!)) { i++; continue; }
    out.push(a[i]!);
  }
  return out;
};
const readable = (t: Targets): string => targetsLine({ ...t, ...(t.session ? { session: t.session.map((s) => s.split('#').pop()!) } : {}) });
const day = (e: number): string => `${new Date(e).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
/** When a rule ends: a day, or a branch being merged; once a branch rule has ended, when and why. */
const until = (r: Pick<Rule, 'expires' | 'untilMerged' | 'endedBy'>): string => {
  if (r.untilMerged) return r.endedBy ? `  ended ${day(r.expires!)}: ${r.untilMerged.branch} was ${r.endedBy}` : `  until ${r.untilMerged.branch} is merged into ${r.untilMerged.into}`;
  return r.expires === undefined ? '' : `  until ${day(r.expires)}`;
};
/** `--until-branch-merged` with no value is the branch checked out where the command runs. */
const branchFlag = (a: string[]): string | undefined | null => {
  const i = a.indexOf('--until-branch-merged');
  if (i < 0) return null;
  return a[i + 1] && !a[i + 1]!.startsWith('--') ? a[i + 1] : undefined;
};

/** One rule as the deck's Context tab and the web's Agents page show it: the same words `rules list` prints. */
export interface RuleView { id: string; state: 'on' | 'off' | 'expired'; text: string; reach: string; sets: string[]; until: string; switch: string | null }

/** Every rule, for the deck and the web. `switch` is the command that turns it on or off; an expired rule has none. */
export function ruleViews(home: string, now: number = Date.now()): RuleView[] {
  settleBranches(home, now);
  return rules(home).map((r) => {
    const state = isExpired(r, now) ? 'expired' : r.on ? 'on' : 'off';
    return { id: r.id, state, text: r.text, reach: readable(r.targets), sets: r.sets, until: until(r).trim(), switch: state === 'expired' ? null : `rules ${state === 'on' ? 'off' : 'on'} ${r.id}` };
  });
}

export function rulesCommand(args: string[], root: string, home: string, out: (t: string) => void, now: number = Date.now()): number {
  const [sub = 'list', first, second, ...more] = words(args);
  try {
    if (sub === 'list') {
      settleBranches(home, now);
      const all = rules(home);
      for (const r of all) out(`${r.id.padEnd(5)} ${(isExpired(r, now) ? 'expired' : r.on ? 'on' : 'off').padEnd(8)} ${r.text}\n        ${readable(r.targets)}${r.sets.length ? `; set ${r.sets.join(', ')}` : ''}${until(r)}`);
      if (!all.length) out('no rules; add one: onecrew rules add "<text>"');
      return 0;
    }
    if (sub === 'add') {
      if (!first) { out(RULES_HELP); return 2; }
      const expires = expiryOf({ ...(flag(args, 'until') ? { until: flag(args, 'until')! } : {}), ...(flag(args, 'for') ? { for: flag(args, 'for')! } : {}) }, now);
      const sets = args.flatMap((x, i) => (x === '--set' && args[i + 1] ? args[i + 1]!.split(',') : []));
      const branch = branchFlag(args);
      const untilMerged = branch === null ? undefined : branchEndOf(root, branch);
      const r = addRule(home, { text: [first, second, ...more].filter(Boolean).join(' '), targets: targetsOf(args, root), sets, ...(expires !== undefined ? { expires } : {}), ...(untilMerged ? { untilMerged } : {}) }, now);
      out(`${r.id} added for ${readable(r.targets)}${r.sets.length ? `, in set ${r.sets.join(', ')}` : ''}${until(r)}. Sessions started in OneCrew are told it with their next request.`);
      return 0;
    }
    if (sub === 'show') return show(args, first, root, home, out, now);
    if ((sub === 'on' || sub === 'off') && first) { const r = switchRule(home, first, sub === 'on'); out(`${r.id} is ${sub}.`); return 0; }
    if (sub === 'remove' && first) { const r = removeRule(home, first); out(`${r.id} removed; sessions that had it are told it is withdrawn.`); return 0; }
    if (sub === 'edit' && first && second) { const r = editRule(home, first, [second, ...more].join(' ')); out(`${r.id}: ${r.text}`); return 0; }
    if (sub === 'target' && first) { const r = targetRule(home, first, targetsOf(args, root)); out(`${r.id} now reaches ${readable(r.targets)}.`); return 0; }
    if (sub === 'until' && first && second) {
      if (second === 'branch-merged') {
        const r = expireRule(home, first, undefined, branchEndOf(root, more[0]));
        out(`${r.id}${until(r)}.`);
        return 0;
      }
      const e = second === 'none' ? undefined : /^\d+[dhm]$/.test(second) ? expiryOf({ for: second }, now) : expiryOf({ until: second }, now);
      const r = expireRule(home, first, e);
      out(`${r.id}${r.expires === undefined ? ' has no end' : until(r)}.`);
      return 0;
    }
    if (sub === 'set') return setCommand(args, root, home, out, [first, second, ...more]);
  } catch (e) { out((e as Error).message); return 1; }
  out(RULES_HELP);
  return 2;
}

function setCommand(args: string[], root: string, home: string, out: (t: string) => void, [verb = 'list', name, id]: (string | undefined)[]): number {
  if (verb === 'list') {
    const sets = ruleSets(home);
    for (const s of sets) out(`${s.name.padEnd(16)} ${(s.on ? 'on' : 'off').padEnd(4)} ${readable(s.targets)}; rules ${rules(home).filter((r) => r.sets.includes(s.name)).map((r) => r.id).join(', ') || 'none'}`);
    if (!sets.length) out('no rule sets; add a rule to one: onecrew rules add "<text>" --set <name>');
    return 0;
  }
  if ((verb === 'on' || verb === 'off') && name) { changeSet(home, name, { on: verb === 'on' }); out(`rule set ${name} is ${verb}.`); return 0; }
  if ((verb === 'add' || verb === 'drop') && name && id) { changeSet(home, name, verb === 'add' ? { add: id } : { drop: id }); out(`${id} ${verb === 'add' ? 'is in' : 'left'} ${name}.`); return 0; }
  if (verb === 'target' && name) { const s = changeSet(home, name, { targets: targetsOf(args, root) }); out(`rule set ${name} now reaches ${readable(s.targets)}.`); return 0; }
  out(RULES_HELP);
  return 2;
}

/** The text a session receives, line by line with where each came from, its size, and what was left out. */
function show(args: string[], session: string | undefined, root: string, home: string, out: (t: string) => void, now: number): number {
  const pane = session ? new PaneStore(root, home).list().find((s) => s.id === session) : undefined;
  if (session && !pane) { out(`no session ${session} in this repository`); return 1; }
  const repo = flag(args, 'repo') ?? root;
  const who: Receiver = { session: session ? sessionKey(repo, session) : '', repo, agent: flag(args, 'agent') ?? pane?.provider ?? '', account: flag(args, 'account') ?? (pane ? pane.account || pane.provider : '') };
  const applied = rulesFor(home, who, now);
  const block = rulesBlock(applied);
  out(block.text || 'No rule reaches this session.');
  if (block.text) {
    out('');
    for (const a of applied.filter((x) => block.sent.includes(x.rule.id))) {
      const dims = DIMENSIONS.filter((d) => a.rule.targets[d]?.length);
      out(`  ${a.rule.id}: aimed at ${dims.length ? dims.join(', ') : 'everyone'}${a.rule.sets.length ? `, from set ${a.rule.sets.join(', ')}` : ''}`);
    }
    out(`  about ${Math.ceil(block.text.length / 4)} tokens (${block.text.length} of ${RULES_LIMIT} characters)`);
  }
  if (block.cut.length) out(`Warning: ${block.cut.join(', ')} not sent: the rules for one session are kept under ${RULES_LIMIT} characters, and the least specific go first.`);
  if (!session && (!who.agent || !who.account)) out('No session, agent or account named: a rule aimed at one is not shown. Name a session, or --agent and --account.');
  out(DELIVERY_NOTE);
  return 0;
}
