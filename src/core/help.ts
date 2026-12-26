/**
 * The text each command shows for `--help`, and what that text is good for besides reading: an option it does not name
 * is a slip, so the command says so and does nothing. Every option a command takes is therefore in its help.
 */
import { RULES_HELP } from './agentpane/rules-cli.ts';
import { USAGE as AGENT_HELP } from './agents/cli.ts';
import { ARCHITECT_HELP } from './architect.ts';
import { BOARD_HELP } from './board/cli.ts';
import { CHANGES_HELP } from './changes.ts';
import { CHAT_HELP } from './chat/cli.ts';
import { COMPANY_HELP } from './company/cli.ts';
import { HR_HELP } from './company/leave-cli.ts';
import { ME_HELP } from './company/me-cli.ts';
import { SWITCH_HELP } from './company/scopes-cli.ts';
import { TIME_HELP } from './company/time-cli.ts';
import { DELIVER_HELP } from './delivery/cli.ts';
import { DEV_HELP } from './devenv.ts';
import { DEVICES_HELP } from './devices.ts';
import { SYNC_HELP } from './devicesync/cli.ts';
import { DOCS_HELP } from './docs.ts';
import { FEEDBACK_HELP } from './feedback.ts';
import { HOST_HELP } from './host/cli.ts';
import { HUB_HELP } from './hub/cli.ts';
import { KICKSTART_HELP } from './kickstart/kickstart.ts';
import { SEARCH_HELP } from './knowledge/cli.ts';
import { LOOK_USAGE } from './look.ts';
import { MESSAGE_HELP } from './messages/cli.ts';
import { MODULES_HELP } from './modules/cli.ts';
import { PERF_HELP } from './perf/capture.ts';
import { PROJECTS_HELP } from './projects.ts';
import { QA_HELP } from './qa/cli.ts';
import { FLAG_USAGE, RELEASE_USAGE } from './release/cli.ts';
import { RELIABILITY_HELP } from './reliability.ts';
import { INBOX_HELP, ROLE_HELP } from './roles/cli.ts';
import { RISK_HELP } from './risk.ts';
import { RUNPLAN_HELP } from './runplan.ts';
import { USAGE as SCHEDULE_HELP } from './schedule/cli.ts';
import { SITE_HELP } from './site/cli.ts';
import { SOCIAL_HELP } from './social/cli.ts';
import { STARTER_HELP } from './starter.ts';
import { STORAGE_HELP } from './storage/cli.ts';
import { ADVISE_HELP, STRUCTURE_HELP } from './structure/cli.ts';
import { STYLE_USAGE } from './style.ts';
import { VERIFICATION_HELP } from './verification.ts';
import { WATCH_HELP } from './watch.ts';
import { suggest } from '../ui/editor.ts';
import { WORKFLOW_USAGE } from './workflows/cli.ts';

export const INIT_HELP = `onecrew init [options]   run in the code repository (the workspace root)

Companions are found automatically: a sibling <name>-business / -visuals / -website repository (shorter name
prefixes and the aliases internal, company, hq, brand, site are tried too, so my-app-api finds my-app-internal),
else a business/, visuals/ or website/ folder inside this repository, plain or grouped under apps/ - whichever
this repository already uses.

  --business <path>  --visuals <path>  --website <path>   use these paths (--company-os <path> is --business)
  --company <name>  --product <name>                       the company this product belongs to (its owner is read from the git remote),
                                                           and the product's folder name in the company OS: <company OS>/products/<product>/
  --no-company                                             (setup only) this is not part of a company
  --rename-company-os                                      (init only) rename the business folder, and its GitHub repository, to <company>-os;
                                                           shows the plan, and does it only with --confirm-rename
  --business-name <name> (same for visuals, website)       create or find it under this name instead of the default
  --single-repo                                            keep companions as folders inside this repository
  --no-business  --no-visuals  --no-website                this workspace has none
  --create                                                 create companions that do not exist yet
  --defaults a,b                                           what start/restart take with no project named
  --check-command "<command>"                              what check runs (e.g. "python -m tools.check")
  --standards minimal|standard|strict|skip                 (setup only) the standards kit preset; --yes alone leaves the kit out`;

export const HELP_OF: Readonly<Record<string, string>> = {
  advise: ADVISE_HELP, agent: AGENT_HELP, agents: AGENT_HELP, architect: ARCHITECT_HELP, board: BOARD_HELP, changes: CHANGES_HELP, chat: CHAT_HELP,
  clockin: TIME_HELP, clockout: TIME_HELP, company: COMPANY_HELP, deliver: DELIVER_HELP, dev: DEV_HELP, devices: DEVICES_HELP, docs: DOCS_HELP,
  feedback: FEEDBACK_HELP, flag: FLAG_USAGE, host: HOST_HELP, hr: HR_HELP, hub: HUB_HELP, inbox: INBOX_HELP, index: SEARCH_HELP,
  kickstart: KICKSTART_HELP, look: LOOK_USAGE, me: ME_HELP, message: MESSAGE_HELP, modules: MODULES_HELP, perf: PERF_HELP, projects: PROJECTS_HELP,
  qa: QA_HELP, release: RELEASE_USAGE, reliability: RELIABILITY_HELP, risk: RISK_HELP, role: ROLE_HELP, rules: RULES_HELP, runplan: RUNPLAN_HELP,
  schedule: SCHEDULE_HELP, scope: SWITCH_HELP, search: SEARCH_HELP, site: SITE_HELP, social: SOCIAL_HELP, starter: STARTER_HELP,
  storage: STORAGE_HELP, structure: STRUCTURE_HELP, style: STYLE_USAGE, sync: SYNC_HELP, timesheet: TIME_HELP, verification: VERIFICATION_HELP,
  watch: WATCH_HELP, init: INIT_HELP, setup: INIT_HELP, workflow: WORKFLOW_USAGE, workflows: WORKFLOW_USAGE,
};

/** What follows is another program's, a project's, or a person's own words, so nothing in it is a slip. */
const PASSES_ON = new Set(['start', 'debug', 'restart', 'rebuild', 'run', 'task', 'test', 'lint', 'build', 'format', 'check', 'exec', 'send', 'sh', '!', 'ask', 'risk', 'note', 'find', 'config', 'hook', 'open',
  // Modules check their own options.
  'budget', 'fleet', 'founder', 'integrations', 'reports', 'verify']);

const WORK = `--message --all --rebase --summary --next --blocker --decision --release --no-check --hours --record --preset --packs --signatures --no-signatures --action --affected --tier
  --staged --message-file --only --depends --after --priority --label --take --branch --id --force --repo --assignee --amend --to-base --from --to --with --stash --force-with-lease --index
  --hunk --title --ready --mine --review --drafts --state --peek --failed --lines --watch --body --merge --assigned --mentions --reason --remove --base --file --tolerance --update --full --pr
  --category --dry-run --cached --changed --no-cache --unit --integration --e2e --days --session --note --why --source --kind --done --limit --since --until --as --notes --name --shared --here --approve
  --changes --comment --due --issue --squash --ignored --test --version --apply --company --scope --service --pack --strict`;
const USAGE = `--here --provider --key-env --login --label --priority --plan --models --force --from --to --cwd --task --note --cloud --out --shared --item --staged --kind --risk --ambiguous --files
  --failed --context --model --prompt-file --account --verify --approve-risk --project --user --at --on-reset --every --port --days --retries --max-tier --filter --trust --untrust --hosting
  --source --reviewed --by --bucket --html --only-provider --only-model --only-phase --only-account --only-project --only-task --only-session --only-user --only-source --effort --i-have-read-the-provider-terms
  --day --run --run-minutes --run-tool-calls --warn`;
/** Options a command explains where it asks for them, and those one OneCrew OS process gives another. */
const ALSO: Readonly<Record<string, string>> = {
  account: USAGE, capacity: USAGE, capabilities: USAGE, models: USAGE, route: USAGE, dispatch: USAGE, queue: USAGE, usage: USAGE, packet: USAGE, monitor: USAGE,
  standards: WORK, work: WORK, next: WORK, resume: WORK, pause: WORK, handoff: WORK, audit: WORK, governance: WORK, policy: WORK, review: WORK, security: WORK, todos: WORK,
  insights: WORK, map: WORK, deps: WORK, clean: WORK, health: WORK, standup: WORK, plan: WORK, decide: WORK, tool: WORK, tools: WORK, files: WORK, doctor: WORK, git: WORK,
  commit: WORK, pr: WORK, issue: WORK, tests: WORK, checks: WORK, flag: '--remove-by',
  agent: '--root --home', schedule: '--log', upgrade: '--no-pull --no-link --run --finish', inbox: '--all', logs: '--follow', runs: '--follow --after', deck: '--web', setup: '--all', uninstall: '--full --keep --shared',
  assets: '--name --visuals --dir --images --color --symbol --agent --tagline --point --seconds --force',
};
const ALWAYS = ['--yes', '--json', '--help'];

const options = (text: string): string[] => text.match(/--[a-z][a-z0-9-]*/g) ?? [];

/**
 * What is wrong with the options of a typed line, or null. An option its command does not know changes nothing: it is
 * said, with the nearest one it does know. Everything after a lone `--` belongs to the program being started.
 */
export function mistyped(args: readonly string[], catalogue: string): string | null {
  const verb = args[0] ?? '';
  const own = HELP_OF[verb] ?? '';
  const rows = catalogue.split('\n').filter((l) => new RegExp(`^ {2}(onecrew )?${verb.replace(/[^\w-]/g, '\\$&')}( |$)`).test(l)).join('\n');
  if (!verb || PASSES_ON.has(verb) || (!own && !rows && !ALSO[verb])) return null;
  const end = args.indexOf('--');
  const known = new Set([...ALWAYS, ...options(own), ...options(rows), ...options(ALSO[verb] ?? '')]);
  const odd = args.slice(1, end < 0 ? undefined : end).map((a) => a.split('=')[0]!).find((a) => /^--?[a-z][\w-]*$/i.test(a) && a.startsWith('--') && !known.has(a));
  if (!odd) return null;
  const near = suggest(odd, [...known]);
  return `unknown option '${odd}'${near ? `; did you mean '${near}'?` : '.'} Nothing was done. Its options: onecrew ${verb} --help`;
}
