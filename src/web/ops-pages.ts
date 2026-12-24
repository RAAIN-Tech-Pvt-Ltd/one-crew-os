/**
 * The Agents, Quality, Releases and Settings pages' data and actions (issue 251). Each is one call into the service the
 * terminal command calls: the verification record and standards kit (`verification`, `standards`), the repository audit
 * (`audit`), the release flow (`release status`, `release plan`, `release guide`) and the daemon's settings (`config`).
 * Agent sessions and their approvals are already served by the daemon (`sessions`, `approvals`, `approve`).
 *
 * A release is planned and taken through its steps here too, by the function `onecrew release` calls. The page may only
 * take the step the flow says comes next, and the browser confirms it, as the terminal asks.
 */
import { join, relative, sep } from 'node:path';
import { addRule, expiryOf, switchRule } from '../core/agentpane/rules.ts';
import { ACCOUNT_IDS } from '../core/agents/list.ts';
import { ruleViews } from '../core/agentpane/rules-cli.ts';
import { dataHome, workspacePaths } from '../core/paths.ts';
import * as flow from '../core/release/flow.ts';
import { VERSION_GUIDE, recommendScheme, versionNotes } from '../core/release/versioning.ts';
import { callRepo, repoRoot } from '../core/repo/api.ts';
import { findStandardsRoot, runChecks } from '../core/standards/checks.ts';
import { apply as applyChange, diff as changeDiff, list as governanceRules, planAdd, planFix, test as governanceTest, validate as governanceValidate } from '../core/standards/governance.ts';
import { applyText, instructionFiles, planInstructionAdd, planInstructionRemove, textDiff } from '../core/standards/instructions.ts';
import { serviceFolder } from '../core/standards/company-rules.ts';
import { loadOptions } from '../core/standards/options.ts';
import { entryFrom, history, record, statusOf, treeKey } from '../core/verification.ts';
import { CONFIG_KEYS } from '../core/workspace.ts';
import { WEB_ACTOR } from './repo-pages.ts';
import type { WebAction } from './server.ts';

export type Configure = (p: { action: 'get' | 'set' | 'unset' | 'list'; key?: string; value?: string }) => unknown;

/** The settings a page may change: the ones `config set` takes, plus the per-project families. */
export const SETTING_KEYS: readonly string[] = [...CONFIG_KEYS, 'reloadKeys.<project>', 'startOptions.<project>'];

/** One change a governance operation would make: what it says, the lines that differ, and how to write it. */
interface GovPlan { file: string; summary: string[]; diff: string[]; write: () => void }

const GOV_OPS = ['add', 'fix', 'instruction-add', 'instruction-remove'];

/**
 * The change `governance add|fix|instruction add|remove` would make, computed by the same functions the terminal uses,
 * so a project rule still only adds and a loosening is still refused.
 */
function governancePlans(std: string, b: Record<string, unknown>): GovPlan[] {
  const text = (k: string): string => { const v = b[k]; if (v !== undefined && typeof v !== 'string') throw new Error(`${k} must be text`); return (v as string | undefined) ?? ''; };
  const show = (f: string): string => relative(std, f).split(sep).join('/');
  const op = text('op');
  if (!GOV_OPS.includes(op)) throw new Error(`op must be one of ${GOV_OPS.join(', ')}`);
  if (op === 'fix') return planFix(std).map((c) => ({ file: show(c.file), summary: c.summary, diff: changeDiff(c).slice(1), write: () => applyChange(c) }));
  if (op === 'add') {
    const value = b.value === undefined ? [] : b.value;
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) throw new Error('value must be a list of text');
    const scope = text('service') ? serviceFolder(std, text('service')) : text('scope');
    const c = planAdd(std, text('kind'), value as string[], scope);
    return c ? [{ file: show(c.file), summary: c.summary, diff: changeDiff(c).slice(1), write: () => applyChange(c) }] : [];
  }
  const c = op === 'instruction-add' ? planInstructionAdd(std, text('file'), text('line')) : planInstructionRemove(std, text('file'), text('line'));
  return [{ file: show(c.file), summary: [c.summary], diff: textDiff(c), write: () => applyText(c) }];
}

export function opsPagesApi(o: { root: string; configure: Configure }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const { root, configure } = o;
  const file = join(workspacePaths(root).dir, 'verification.jsonl');
  const standards = (): { std: string; options: ReturnType<typeof loadOptions> } => { const std = findStandardsRoot(root) ?? root; return { std, options: loadOptions(std) }; };
  const repo = (): string | null => { try { return repoRoot(root); } catch { return null; } };
  return {
    endpoints: {
      // The verification state the terminal's `verification` prints, and the kit's rows from `standards status`.
      quality: async () => {
        const { std, options } = standards();
        const status = statusOf(history(file), options ? treeKey(std) : '');
        return { installed: !!options, verification: status, standards: await callRepo(root, 'standards.status', {}) };
      },
      // The person's own rules for agents (issue 221): the same rows `rules list` prints and the deck's Context tab draws.
      rules: () => ({ rules: ruleViews(dataHome()) }),
      // The audit reads every tracked file and may ask the package tools, so the page asks for it on a button.
      audit: () => callRepo(root, 'tool.audit', { who: WEB_ACTOR }),
      releases: () => {
        const at = repo();
        if (!at) return { repository: false };
        const c = flow.config(at);
        const suggestion = flow.suggest(at);
        const before = suggestion.since ? suggestion.since.slice(c.tagPrefix.length) : null;
        const open = flow.releases(at).filter((r) => !flow.closed(r)).map((r) => ({
          version: r.version, kind: r.kind, branch: r.branch, standing: flow.standing(r), next: flow.nextStep(at, r), asks: flow.stepAsks(at, r), last: r.events.at(-1) ?? null,
        }));
        // The flow acts on the newest open release, so only that one's step can be taken.
        return {
          repository: true,
          open: open.map((r, i) => ({ ...r, active: i === open.length - 1 })),
          suggestion: { ...suggestion, notes: versionNotes(suggestion.version, before, c.scheme) },
          scheme: { inUse: c.scheme, recommended: recommendScheme(at) },
          environments: c.environments.map((e) => ({ name: e.name, approval: flow.needsApproval(e), deploys: !!e.deploy })),
          guide: VERSION_GUIDE,
        };
      },
      settings: () => ({ settings: configure({ action: 'list' }), keys: SETTING_KEYS }),
      // What `governance list`, `files` and `validate` print for a scope or a service, and with `path` what `test` names.
      governance: (q) => {
        const std = findStandardsRoot(root);
        if (!std) return { installed: false };
        const show = (f: string): string => relative(std, f).split(sep).join('/');
        const scope = q.get('service') ? serviceFolder(std, q.get('service')!) : (q.get('scope') ?? '');
        const path = q.get('path');
        return {
          installed: true,
          scope,
          rules: governanceRules(std, scope).map((r) => ({ ...r, file: show(r.file) })),
          files: instructionFiles(std, scope),
          problems: governanceValidate(std).map((p) => ({ ...p, file: show(p.file) })),
          ...(path ? { protects: governanceTest(std, path).map((r) => ({ ...r, file: show(r.file) })) } : {}),
        };
      },
    },
    actions: {
      // `rules on|off <id>`: a rule kept in this person's own data folder, changed back as easily, so no confirm.
      rule: {
        run: (b) => {
          if (typeof b.id !== 'string' || !/^R-\d+$/.test(b.id)) throw new Error('id is a rule id, such as R-1');
          if (typeof b.on !== 'boolean') throw new Error('on is true or false');
          const r = switchRule(dataHome(), b.id, b.on);
          return { said: `${r.id} is ${r.on ? 'on' : 'off'}.` };
        },
      },
      // `rules add`: also only in this person's own data folder.
      'rule-add': {
        run: (b) => {
          const agent = typeof b.agent === 'string' ? b.agent : '';
          if (agent && !(ACCOUNT_IDS as readonly string[]).includes(agent)) throw new Error(`'${agent}' is not an agent OneCrew starts sessions with: ${ACCOUNT_IDS.join(', ')}`);
          const expires = typeof b.until === 'string' && b.until ? expiryOf({ until: b.until }) : undefined;
          const r = addRule(dataHome(), { text: typeof b.text === 'string' ? b.text : '', targets: { ...(agent ? { agent: [agent] } : {}), ...(b.here === true ? { repo: [root] } : {}) }, ...(expires !== undefined ? { expires } : {}) });
          return { said: `${r.id} added. Sessions are told it with their next request.` };
        },
      },
      // `verification record` at the fast tier: the slower tiers run for minutes, so they stay in the terminal.
      'quality-record': {
        run: async () => {
          const { std, options } = standards();
          if (!options) throw new Error('no standards are set up here, so there are no checks to run. Run setup: the Setup page, or onecrew setup in a terminal');
          const key = treeKey(std);
          const e = entryFrom(await runChecks(std, options, { tier: 'fast' }), { session: WEB_ACTOR.session, treeKey: key });
          record(file, e);
          return { said: `${e.state}: ${e.counts.pass} passed, ${e.counts.fail} failed, ${e.counts.skip} skipped, ${e.counts.blocked} blocked`, entry: e };
        },
      },
      // The change a governance operation would make, as a dry run: nothing is written.
      'governance-plan': {
        run: (b) => {
          const std = findStandardsRoot(root);
          if (!std) throw new Error('no standards are set up here. Run setup: the Setup page, or onecrew setup in a terminal');
          const plans = governancePlans(std, b);
          return { said: plans.length ? `would change ${plans.length} file${plans.length === 1 ? '' : 's'}; nothing is written yet` : 'nothing to change', changes: plans.map(({ file, summary, diff }) => ({ file, summary, diff })) };
        },
      },
      // The same change written. It changes the rules agents follow, so it needs confirm, and it is planned again first.
      'governance-apply': {
        confirm: true,
        run: (b) => {
          const std = findStandardsRoot(root);
          if (!std) throw new Error('no standards are set up here. Run setup: the Setup page, or onecrew setup in a terminal');
          const plans = governancePlans(std, b);
          for (const p of plans) p.write();
          return { said: plans.length ? `changed ${plans.map((p) => p.file).join(', ')}` : 'nothing to change', changes: plans.map(({ file, summary, diff }) => ({ file, summary, diff })) };
        },
      },
      // `config set <key> <value>`, or `config unset <key>` when the value is empty: the same function the terminal reaches.
      'settings-set': {
        run: (b) => {
          if (typeof b.key !== 'string' || !b.key.trim()) throw new Error('key is required');
          const value = typeof b.value === 'string' ? b.value : '';
          configure(value.trim() ? { action: 'set', key: b.key, value } : { action: 'unset', key: b.key });
          return { said: value.trim() ? `${b.key} is set.` : `${b.key} is cleared.`, value: configure({ action: 'get', key: b.key }) };
        },
      },
    },
  };
}
