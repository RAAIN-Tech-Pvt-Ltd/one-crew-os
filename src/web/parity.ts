/**
 * The terminal-to-web parity matrix. Rows come from the real command inventory (`commandList`), joined with what the
 * web actually serves. A command the web does not cover is an exception with a reason and an owner; nothing is
 * claimed by default. Under ADR 0009 a feature is built once in a core service and rendered in both: a web page or
 * endpoint calls that service and holds no logic of its own.
 */
import { commandList } from '../ui/commands.ts';

/**
 * `supported`: a dedicated web action completes the workflow. `read-only`: a dedicated data endpoint shows it.
 * `in-terminal`: the browser's terminal runs the same deck, so the command and its screens work as they do in the terminal.
 */
export type WebState = 'supported' | 'read-only' | 'in-terminal' | 'terminal-only';

export interface Coverage {
  state: Exclude<WebState, 'terminal-only'>;
  /** The route or action the browser uses. */
  via: string;
  /** The shared service both interfaces call. */
  service: string;
  permission: string;
  /** What the browser shows while it runs, and whether it can be cancelled. */
  progress: string;
  /** `file :: test title` of the end-to-end test that proves it. */
  test: string;
}

export interface Exception {
  reason: string;
  owner: string;
}

const CROSS = 'test/daemon.test.ts :: a change in the terminal shows in the web, and a change in the web shows in the terminal';
const SESSION = 'signed-in session cookie';
const REPO = 'test/web-repo-pages.test.ts :: the Git and Work map pages make the same changes as the git and work commands';
const REPO_NEW = 'test/web-repo-pages.test.ts :: the Git page gets a person off the base branch, and adds a new file';
const OPS = 'test/web-ops-pages.test.ts :: the Quality, Releases and Settings pages read and change what the terminal commands read and change';

/** What the web covers today, by command. Add a row only with the test that proves it. */
export const COVERED: Record<string, Coverage> = {
  status: { state: 'read-only', via: 'GET /api/status', service: 'supervisor.status', permission: SESSION, progress: 'one read, nothing to cancel', test: CROSS },
  projects: { state: 'read-only', via: 'GET /api/status (projects)', service: 'supervisor.status', permission: SESSION, progress: 'one read, nothing to cancel', test: CROSS },
  runs: { state: 'read-only', via: 'GET /api/runs[?state=<group>&q=<words>] lists the runs with counts by group, GET /api/runs?id=<run>&after=<n> reads one, GET /api/runs?id=<run>&file=<path> one file\'s diff from its recorded changes (the sessions page opens it per file); GET /api/sessions?id=<session>&file=<path> one uncommitted file of that session\'s folder as a diff, only for a path its git status lists; requests waiting for a person in any workspace on this computer are listed at GET /api/approvals and answered yes or no at POST /api/action/approve with the workspace they wait in (confirm required; the terminal answers in the session, and remembering, changing or stopping stay there); the status page follows one run live at GET /api/runs/stream?id=<run> (server-sent events, a reconnect sends the last number it holds)', service: 'RunStore', permission: SESSION, progress: 'the stream ends with the run; nothing to cancel', test: 'test/runs.test.ts :: the status page lists the agent runs and follows one live' },
  jobs: { state: 'read-only', via: 'GET /api/jobs; what the jobs told the person is at GET /api/notices (the terminal lists the same with schedule notices); what each job ran and spent is at GET /api/jobusage[?days=<n>] (the terminal prints the same with schedule usage); every job run with what it changed and where it went is at GET /api/jobaudit[?days=<n>] (schedule audit)', service: 'supervisor.status and the schedule file', permission: SESSION, progress: 'one read, nothing to cancel', test: CROSS },
  schedule: { state: 'supported', via: 'page /jobs; GET /api/schedule (the jobs, how each last ended, what they did); POST /api/action/schedule-add, -pause, -resume, -run, -remove (confirm required) and -install (confirm required). GET /api/automations has the rows the deck\'s Agents overview draws. Notices, templates and usage stay in the browser terminal', service: 'scheduleCommand and overview', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'a job started by hand goes on by itself; the page reads how it stands', test: 'test/web-jobs-page.test.ts :: jobs are added, paused, started and removed on the page as in the terminal' },
  '/': { state: 'read-only', via: 'GET /api/commands', service: 'commandList', permission: SESSION, progress: 'one read, nothing to cancel', test: 'test/web.test.ts :: the commands endpoint serves the engine catalogue' },
  inbox: { state: 'supported', via: 'page /inbox (with a role filter) and /briefings; GET /api/inbox[?all=1][&role=<name>], GET /api/briefings; POST /api/action/inbox-approve (confirm required), inbox-reject (a reason required), inbox-return (a reason of 200 characters at most), inbox-done, inbox-ignore, each with by and authority when the role has owners', service: 'role service (inboxEntries, briefings, answerItem)', permission: `${SESSION}, CSRF token, idempotency key; approving also needs confirm`, progress: 'one write; approving writes once, a second approval anywhere is refused', test: 'test/web-pages.test.ts :: sending a matter back on the web and in the terminal is the same answer, with the same limits' },
  role: { state: 'supported', via: 'page /roles, /connections and /runs; GET /api/roles, /api/connections, /api/roleruns; POST /api/action/role (on or off), /api/action/connection (connect or disconnect), /api/action/role-setup (role on --connect with its answers), /api/action/role-run (one the engine reads for) and /api/action/role-repositories. Running an agent role, prompting, recording and scoring a role (role eval --agents, which spends tokens) stay in the browser terminal', service: 'role service (roleRows, connectionRows, roleRuns, switchRole, setConnection)', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'one write, nothing to cancel', test: 'test/web-pages.test.ts :: rejecting needs a reason on the web as in the terminal, and turning a role on or connecting is the same change' },
  start: { state: 'supported', via: 'page /projects; POST /api/action/start', service: 'supervisor.start', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when the entry is running; stop cancels it', test: CROSS },
  'git status': { state: 'read-only', via: 'page /git; GET /api/git (status and the last 10 commits)', service: 'repoApi git.status and git.log', permission: SESSION, progress: 'one read, nothing to cancel', test: REPO },
  'git log': { state: 'read-only', via: 'page /git; GET /api/git (the last 10 commits)', service: 'repoApi git.log', permission: SESSION, progress: 'one read, nothing to cancel', test: REPO },
  'git commit': { state: 'supported', via: 'page /git; POST /api/action/git-commit (message, optionally stage every tracked change). Amend, skipping checks and committing to the base branch stay in the terminal', service: 'repoApi git.commit', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when committed; the fast checks run first', test: REPO },
  'git stage': { state: 'supported', via: 'page /git (Include, beside a file); POST /api/action/git-stage with the files', service: 'repoApi git.stage', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when staged', test: REPO_NEW },
  'git unstage': { state: 'supported', via: 'page /git (Leave out, beside a staged file); POST /api/action/git-unstage with the files', service: 'repoApi git.unstage', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when unstaged; the edits are kept', test: REPO_NEW },
  'git branch': { state: 'supported', via: 'page /git (New branch); POST /api/action/git-branch with a name. It starts from the base branch; starting elsewhere, listing and deleting stay in the terminal', service: 'repoApi git.branchCreate', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when the branch is checked out', test: REPO_NEW },
  'git pull': { state: 'supported', via: 'page /git; POST /api/action/git-pull. A rebase pull stays in the terminal', service: 'repoApi git.pull', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'answers when pulled', test: REPO },
  'git push': { state: 'supported', via: 'page /git; POST /api/action/git-push (confirm required, as the terminal asks). A forced push, skipping checks and pushing to the base branch stay in the terminal', service: 'repoApi git.push', permission: `${SESSION}, CSRF token, idempotency key, confirm`, progress: 'answers when pushed; the pull-request checks run first', test: REPO },
  setup: { state: 'supported', via: 'page /setup; GET /api/setup (the parts with where each stands, the question being asked as a form, and everything said so far); GET /api/setup-parts (where the company\'s parts stand); POST /api/action/setup-start (scope, or one part of the company), setup-answer (the answer; empty takes the default) and setup-cancel. The steps are the terminal\'s own, so a setup begun in one can be carried on in the other. A program\'s own sign-in screen and installing a missing assistant need a terminal: the page says the command to run', service: 'runSetup through SetupSession', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'the page shows each question as it is asked and reads again while setup works; leaving setup keeps the answers given', test: 'test/web-setup.test.ts :: setup runs in the browser as the same questions the terminal asks, and either interface can carry on what the other began' },
  work: { state: 'supported', via: 'page /work; GET /api/work (open items and the next one); POST /api/action/work-add (title, priority, due day, labels), work-claim (taking over another session\'s item needs confirm), work-note, work-done (a recorded reason only when the checks cannot pass). Ordering, blocking and dropping stay in the terminal', service: 'repoApi work.list, work.next, work.add, work.start, work.note, work.done', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'one write; done runs the checks first', test: REPO },
  restart: { state: 'supported', via: 'page /projects; POST /api/action/restart (confirm required). rebuild stays in the browser terminal', service: 'supervisor.restart (supervisor.stop, then supervisor.start with the answers it was started with)', permission: `${SESSION}, CSRF token, idempotency key, confirm`, progress: 'answers when the project is running again', test: CROSS },
  logs: { state: 'read-only', via: 'page /projects; GET /api/logs?name=<name>[&n=<lines>]. Following a service or searching the lines stays in the browser terminal', service: 'supervisor.logs', permission: SESSION, progress: 'one read, nothing to cancel', test: CROSS },
  stop: { state: 'supported', via: 'page /projects; POST /api/action/stop', service: 'supervisor.stop', permission: `${SESSION}, CSRF token, idempotency key, confirm`, progress: 'answers when each entry is stopped', test: CROSS },
  verification: { state: 'supported', via: 'page /quality; GET /api/quality (the latest state, whether the files changed since, and earlier states); POST /api/action/quality-record runs the fast tier and records it. The full and pr tiers run for minutes and stay in the terminal', service: 'verification record and runChecks', permission: `${SESSION}, CSRF token`, progress: 'the page says Working until the checks finish; not cancellable from the page', test: OPS },
  ask: { state: 'supported', via: 'page /agents (Start a session, with the account, the request and whether it may edit files); GET /api/agent-accounts, GET /api/session-log?id=<session>; POST /api/action/session-start', service: 'runs/start.ts starterFor, the turn the Agents tab runs', permission: `${SESSION}, CSRF token, idempotency key; only a connected account`, progress: 'the conversation is read while it runs; Stop ends it', test: 'test/web-forms.test.ts :: an agent session is started and carried on from the page, as the same session the terminal has' },
  continue: { state: 'supported', via: 'page /agents (a session opens its conversation beside the page); GET /api/session-log?id=<session> (the conversation as entries, the waiting request and the session\'s settings); POST /api/action/session-say, session-set (model, thinking, mode, may edit), session-allow and session-delete (both need confirm). Carrying a session on in another account stays in the browser terminal', service: 'runs/start.ts starterFor', permission: `${SESSION}, CSRF token, idempotency key; refused while the session is still answering`, progress: 'the conversation is read while it runs; Stop ends it', test: 'test/web-forms.test.ts :: an agent session is started and carried on from the page, as the same session the terminal has' },
  rules: { state: 'supported', via: 'page /agents (Your rules card: each rule, on, off or expired, with who it reaches, and Turn on or Turn off); GET /api/rules; POST /api/action/rule with id and on, rule-add with the text, an agent, this repository only and a last day. edit, target, sets and show stay in the browser terminal', service: 'agentpane/rules-cli.ts ruleViews, rules.ts addRule and switchRule', permission: `${SESSION}, CSRF token`, progress: 'one call; nothing to cancel', test: 'test/rules-views.test.ts :: the web reads the same rules and turns one off, and refuses what is not a rule' },
  governance: { state: 'supported', via: 'page /quality (Governance card: problems, rules, instruction files, which rules protect a path, Fix with its diff); GET /api/governance[?scope=<folder>|service=<name>][&path=<file>] is list, files, validate and test; POST /api/action/governance-plan with op add, fix, instruction-add or instruction-remove returns the diff and writes nothing; POST /api/action/governance-apply writes the same change (confirm required). sync stays in the terminal', service: 'standards/governance.ts and instructions.ts', permission: `${SESSION}, CSRF token, confirm for a write`, progress: 'one call; nothing to cancel', test: 'test/web-ops-pages.test.ts :: governance in the browser plans before it writes, and refuses what the terminal refuses' },
  'governance files': { state: 'read-only', via: 'page /quality (Governance card, Instruction files); GET /api/governance[?scope=<folder>] (files)', service: 'standards/instructions.ts instructionFiles', permission: SESSION, progress: 'one read, nothing to cancel', test: 'test/web-ops-pages.test.ts :: governance in the browser plans before it writes, and refuses what the terminal refuses' },
  'governance instruction': { state: 'supported', via: 'POST /api/action/governance-plan with op instruction-add or instruction-remove, file and line, returns the diff; POST /api/action/governance-apply writes it (confirm required). A pointer file and a secret-looking line are refused, as in the terminal', service: 'standards/instructions.ts', permission: `${SESSION}, CSRF token, confirm for a write`, progress: 'one call; nothing to cancel', test: 'test/web-ops-pages.test.ts :: governance in the browser plans before it writes, and refuses what the terminal refuses' },
  'company people': { state: 'supported', via: 'page /people; GET /api/people (each person\'s department, position, authority, manager, teams, what the scope policy lets them reach, grants held below GitHub and onboarding; no email address); POST /api/action/people-add (confirm required; the GitHub username is looked up for its number), people-import (reads an organization\'s teams), people-sync and people-invite (confirm required; add and onboard the members, invite by email) and people-onboard (confirm required). contact, whoami and offboard stay in the browser terminal', service: 'company/hiring.ts hire, github-org.ts fetchSnapshot, onboard.ts onboard', permission: `${SESSION}, CSRF token, idempotency key; adding and onboarding also need confirm, and the hiring decision the terminal needs`, progress: 'one call; onboarding says what GitHub confirmed and what waits', test: 'test/web-forms.test.ts :: people are added, hired and onboarded from the page under the rules of the terminal' },
  'company department': { state: 'supported', via: 'page /people (Departments); GET /api/people (departments, each with its lead, people and products); POST /api/action/department-add, department-change (name and lead), department-remove (confirm required, with where its people go) and people-move (a department for one person or several, or one person\'s position and manager)', service: 'company/departments.ts', permission: `${SESSION}, CSRF token, idempotency key; a company owner or a system administrator`, progress: 'one call', test: 'test/departments.test.ts :: departments are kept from the page under the rules of the terminal' },
  'company hiring': { state: 'supported', via: 'page /people (Who may add people); GET /api/people (choices.approvals); POST /api/action/hiring-rule (confirm required) with approvals 1 or 2', service: 'company/decisions.ts setHiringApprovals', permission: `${SESSION}, CSRF token, idempotency key; also needs confirm and a company owner`, progress: 'one call', test: 'test/web-forms.test.ts :: people are added, hired and onboarded from the page under the rules of the terminal' },
  upgrade: { state: 'supported', via: 'page /settings (Version), on a computer and on a company server; GET /api/update; POST /api/action/update-check, update-apply and update-back (confirm required), update-checks', service: 'update/job updateView, target and startUpdate', permission: `${SESSION}, CSRF token, idempotency key; on a company server a company owner or system administrator`, progress: 'a process of its own writes each step, which the page reads until it ends; one at a time', test: 'test/update.test.ts :: the page and the command move a copy to a version, and a version that does not start is undone' },
  'runs team': { state: 'supported', via: 'page /runs (Work done by coding agents); GET /api/team-work[?days=<1 to 366>], on a company server for owners and system administrators; the record is turned on in /settings', service: 'runs/team teamWork', permission: SESSION, progress: 'one read, nothing to cancel', test: 'test/team-work.test.ts :: a finished run is one line in the company repository, once the company keeps the record' },
  'company records': { state: 'supported', via: 'page /settings and page /setup on this computer, when company records are still in the product; GET /api/company-records (the folder, what is left, what differs); POST /api/action/company-records-move (confirm required). A company server keeps its records in the company repository already', service: 'company/home recordsState and moveToCompany', permission: `${SESSION}, CSRF token, idempotency key; needs confirm`, progress: 'one call; nothing moves when a file differs', test: 'test/company-home.test.ts :: the command and the page move what is still in the product' },
  'company settings': { state: 'supported', via: 'page /settings, on a computer and on a company server; GET /api/company-settings; POST /api/action/company-setting (confirm required) with a key and its value', service: 'company/settings companySettings and setCompanySetting', permission: `${SESSION}, CSRF token, idempotency key; with an employee registry, a company owner or a system administrator`, progress: 'answers when it is saved', test: 'test/company-settings.test.ts :: the company settings read and change the same rules in the terminal and in the browser' },
  'company decision': { state: 'supported', via: 'page /decisions; GET /api/decisions (newest first, with the state, stale when the approved file changed, and who may approve); POST /api/action/decision-propose, decision-approve (confirm required) and decision-reject, each with by, which is the GitHub sign-in where the company requires it. import, supersede and archive stay in the browser terminal', service: 'company/decisions.ts propose, approve and reject', permission: `${SESSION}, CSRF token, idempotency key; approving also needs confirm`, progress: 'one write; a decision already decided is refused', test: 'test/web-company-pages.test.ts :: approving asks the browser to confirm, and keeps every rule the terminal has' },
  standards: { state: 'read-only', via: 'page /quality; GET /api/quality (standards)', service: 'repoApi standards.status', permission: SESSION, progress: 'one read, nothing to cancel', test: OPS },
  audit: { state: 'read-only', via: 'page /quality, on a button; GET /api/audit', service: 'repoApi tool.audit', permission: SESSION, progress: 'the page says it is running; it takes a minute or more and is not cancellable', test: OPS },
  release: { state: 'supported', via: 'page /pipeline (Releases); GET /api/pipeline (each environment with its address, last test run and what is deployed, the open release with its next step and what stands against a go, open bugs, the automation switches), GET /api/releases (version notes and numbering). POST /api/action/release-plan, release-step (the step the flow says is next and no other), release-no-go, release-rollback, release-abandon, environment-save, environment-remove, release-automate, release-ci and release-secret (the value goes to GitHub and is not kept)', service: 'releaseCommand, release/environments.ts, follow.ts and ci.ts', permission: `${SESSION}, CSRF token, idempotency key; a step also needs confirm`, progress: 'a step of more than a few seconds goes on after the request, and the page shows it running and how it ended', test: 'test/pipeline.test.ts :: the page takes the same steps, and a long one goes on after the request' },
  host: { state: 'supported', via: 'page /server on this computer (connect, disconnect, what the server may start here) and on the company server (its agent, repositories and people); POST /api/action/server-connect, server-disconnect and server-runs. The company\'s GitHub, Google Drive and Slack are connected there with connect-start, connect-check and connect-remove, and a person\'s own GitHub with connect-mine; the way back is /connect/*. host show and host do are the switch between My computer and Company: POST /api/action/company-view, GET /api/company-waiting, then every page and action of the server through GET /api/app/read/* and POST /api/app/do/* there. On the server /git, /qa and /pipeline read GitHub (GET /api/github-repos, github-work, github-checks, github-deployments, github-releases) and write with github-issue, github-release, github-workflow and github-rerun; in a terminal gh does the same. serve and init start the server itself and stay in a terminal', service: 'host/relay.ts, host/remote-runs.ts and web/hosted-api.ts', permission: `${SESSION}, CSRF token, idempotency key; on the server, what the person\'s authority allows`, progress: 'the page reads the connection while it is made', test: 'test/host-server.test.ts :: each person sees and does only what their authority allows, and nothing of a computer is on the server' },
  chat: { state: 'supported', via: 'the chat button on every page; GET /api/chat; POST /api/action/chat-ask and chat-clear. The agent, model and thinking are set on /server', service: 'chat/service.ts ChatService', permission: `${SESSION}, CSRF token, idempotency key; answered from what the asker may read`, progress: 'the panel shows it is being answered', test: 'test/chat.test.ts :: what a question is answered from is limited to the person who asks' },
  models: { state: 'supported', via: 'page /models; GET /api/models (what models list, mode, usage free-models and usage phase-budget print, with where each list came from), GET /api/models-explain?request=<words>|item=<W-n>; POST /api/action/models-prefer, models-reset (clearing every kind needs confirm), models-preset (confirm required), models-mode, models-kinds, free-models-filter, phase-budget; a change to the project\'s shared list needs confirm', service: 'runAgentOps, the function the models and usage commands call', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'one write, nothing to cancel', test: 'test/web-models.test.ts :: a change on the Models page changes what models list prints' },
  'qa run': { state: 'supported', via: 'page /qa (cases by source, tag and target, the phone, run now or on a schedule; one run with its live screen, steps and evidence); GET /api/qa, /api/qa-run?id=<Q-id>, /api/qa-devices, /api/qa-live?run=<Q-id>&case=<case> (motion JPEG), /api/qa-file/<Q-id>/<file> (what the record lists and nothing else); POST /api/action/qa-start, qa-schedule, qa-device, qa-pause, qa-go, qa-stop. qa-trace opens the trace viewer\'s own window on this computer. --headed stays in the browser terminal', service: 'qa/start.ts, a qa run in a process of its own, and qa/runs.ts', permission: `${SESSION}, CSRF token, idempotency key; a case is started by its name only`, progress: 'the live screen and each step; Pause and Stop act before the next action', test: 'test/web-qa.test.ts :: a run started on the page is watched live and lists its evidence when it is done' },
  tests: { state: 'supported', via: 'page /qa (Repository tests); GET /api/tests (recent runs, failing, flaky and slower tests, what was reused), GET /api/tests-select (which test files the change reaches; runs nothing); POST /api/action/tests-run with a selection, tests-stop', service: 'the tests command in a process of its own; repoApi tests.history, tests.report and tests.detect', permission: `${SESSION}, CSRF token, idempotency key`, progress: 'the page says what is running and since when, and stops it', test: 'test/web-tests-page.test.ts :: the page runs the tests a change reaches with the same command as the terminal and shows the same history' },
  'qa pr': { state: 'supported', via: 'page /qa (Pull requests): each open pull request with its result, Test, Let an agent fix it, the automatic tests, the workflow and what follows a test; GET /api/qa-pulls; POST /api/action/qa-pull, qa-rework, qa-auto, qa-flow, qa-ci, schedule-install. On a company server: GET /api/github-qa, /api/github-qa-found; POST /api/action/github-qa-test, github-qa-setup', service: 'qa/pull.ts testPull, qa/rework.ts, qa/flow.ts, qa/auto.ts, qa/ci.ts, host/github-work.ts', permission: SESSION, progress: 'a process of its own; the page reads its record every 5 s', test: 'test/web-qa.test.ts :: pull requests are listed with their tests, and the flow, the automatic tests and the workflow are set on the page' },
  'qa cases': { state: 'read-only', via: 'page /qa; GET /api/qa. A file that is no case is named with why; cases are edited in the repository', service: 'qa/cases.ts', permission: SESSION, progress: 'one read, nothing to cancel', test: 'test/web-qa.test.ts :: a run started on the page is watched live and lists its evidence when it is done' },
  'qa plan': { state: 'supported', via: 'page /qa (Drafts); POST /api/action/qa-draft from your own words, a document, an issue or every page of a folder, qa-accept with all or some of a draft, qa-reject', service: 'qa/draft.ts draftCases, qa/plan.ts acceptDraft and dropDraft', permission: `${SESSION}, CSRF token, idempotency key; never over a file that is there`, progress: 'one write, nothing to cancel', test: 'test/web-qa.test.ts :: drafts and findings are answered on the page as in the terminal' },
  message: { state: 'read-only', via: 'the Inbox page: an agent\'s first message to someone waits there for a yes, and what people answer arrives there. The Connections page connects the chat apps: GET /api/chat-apps; POST /api/action/chat-app-connect and chat-app-remove (confirm required), chat-app-test, people-contact. Writing a message is a terminal command', service: 'messages.answerMessage and takeReplies, which the Inbox and the schedule call', permission: SESSION, progress: 'none', test: 'test/messages.test.ts :: what a person answers comes back into the Inbox of whoever wrote to them, once' },
  social: { state: 'supported', via: 'page /posts (calendar, list, plans, one post with its pictures and videos) and /inbox; GET /api/social-posts, /api/social-post?id=<P-n>, /api/media/<file>; POST /api/action/social-approve (confirm required), social-change, social-reject, social-edit, social-retry, social-remove (confirm required), social-pause, social-plan-add, social-plan-pause, social-plan-remove (confirm required). Clips, a lead time and writing one again at once stay in the browser terminal', service: 'social/approval.ts and publisher.ts, the functions the social command calls', permission: `${SESSION}, CSRF token; an answer takes the same person the terminal does, and the version they saw`, progress: 'one read; nothing to cancel', test: 'test/web-posts.test.ts :: an answer on the page takes the person the terminal takes, and only for the version they saw' },
  'social accounts': { state: 'supported', via: 'page /connections (Social accounts); GET /api/social-accounts (the accounts and until when each sign-in lasts, which platforms have an app, the sign-in that is open now); POST /api/action/social-app keeps the company\'s app for a platform, social-connect returns the platform\'s address and waits for the return on this computer, or at /connect/social on a company server, social-finish takes the address it ended on where it cannot come back by itself, social-disconnect (confirm required)', service: 'social/accounts.ts, the functions the social command calls', permission: `${SESSION}, CSRF token; in a company, a person who may approve posts`, progress: 'the page looks for the result until the sign-in is done, refused or ten minutes old', test: 'test/web-social.test.ts :: a sign-in started on the page comes back to this computer and the account is there' },
  config: { state: 'supported', via: 'page /settings; GET /api/settings (what config list prints and the keys it takes); POST /api/action/settings-set sets a key, or clears it with an empty value', service: 'the daemon configure function the config command calls', permission: `${SESSION}, CSRF token`, progress: 'one write, nothing to cancel', test: CROSS },
};

/** What every other command has: the browser page is the deck itself, in a pseudo terminal on this computer. */
export const IN_TERMINAL: Coverage = {
  state: 'in-terminal',
  via: 'the browser terminal (page /)',
  service: 'the same deck program, run in a pseudo terminal',
  permission: `${SESSION}, same origin, CSRF token`,
  progress: 'as in the terminal: output streams, Ctrl+C and stop work the same',
  test: 'test/web-deck.test.ts :: commands typed in the browser terminal are answered by the real deck',
};

/** Commands that cannot run in the browser, with why. */
export const INTENTIONAL: Record<string, Exception> = {
  ui: { reason: 'it starts and stops the web service itself, so it is only reachable from outside it', owner: 'core' },
  uninstall: { reason: 'it stops the background service that serves the page, so it runs in a terminal', owner: 'core' },
};

export interface Row {
  command: string;
  description: string;
  state: WebState;
  coverage?: Coverage;
  exception?: Exception;
}

/** The first word of a help entry such as `restart|rebuild`: the name the matrix and the tests use. */
const key = (command: string): string => command.split('|')[0]!;

export function matrix(): Row[] {
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const { command, description } of commandList()) {
    const k = key(command);
    if (seen.has(k)) continue;
    seen.add(k);
    const coverage = COVERED[k];
    if (coverage) rows.push({ command: k, description, state: coverage.state, coverage });
    else if (INTENTIONAL[k]) rows.push({ command: k, description, state: 'terminal-only', exception: INTENTIONAL[k] });
    else rows.push({ command: k, description, state: 'in-terminal', coverage: IN_TERMINAL });
  }
  return rows;
}

const cell = (text: string): string => text.replace(/\|/g, '\\|');

export function renderMatrix(): string {
  const rows = matrix();
  const count = (s: WebState) => rows.filter((r) => r.state === s).length;
  const covered = rows.filter((r) => r.coverage);
  const exceptions = rows.filter((r) => r.exception);
  return [
    '# Terminal and web parity',
    '',
    '| Owner | Status | Last reviewed |',
    '| --- | --- | --- |',
    '| core | Draft: generated, do not edit | 2026-12-06 |',
    '',
    'Generated by `npm run parity` from the command inventory and `src/web/parity.ts`; a test fails when this file is stale.',
    'The browser page is the deck itself, running in a pseudo terminal on this computer, so every command and screen of the terminal is in the browser: one program, two windows.',
    'A command is marked **supported** when a dedicated web action completes it, **read-only** when a data endpoint shows it, and **in-terminal** when it runs in the browser terminal. Each names the test that proves it.',
    'The end-to-end test types a sample of commands into the browser terminal and reads the deck\'s answers; it does not run all of them one by one.',
    'Commands that open something on the computer (`folder`, `editor`, `terminal`, `open`, `copy`) act on the computer that runs the service. The web listens on 127.0.0.1 only, so that is the computer the browser is on; none of these was run from the browser.',
    '',
    '## Summary',
    '',
    `${rows.length} commands: ${count('supported')} supported, ${count('read-only')} read-only, ${count('in-terminal')} in the browser terminal, ${count('terminal-only')} terminal-only.${count('terminal-only') ? '' : ' Every command is available in the browser.'}`,
    '',
    '## Covered by the web',
    '',
    '| Terminal command | Web | State | Shared service | Permission | Progress and cancel | Test |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...covered.map((r) => `| \`${cell(r.command)}\` | \`${cell(r.coverage!.via)}\` | ${r.state} | ${cell(r.coverage!.service)} | ${cell(r.coverage!.permission)} | ${cell(r.coverage!.progress)} | ${cell(r.coverage!.test)} |`),
    '',
    '## Not in the browser',
    '',
    'Each row is an exception with a reason and an owner.',
    '',
    '| Terminal command | What it does | Reason | Owner |',
    '| --- | --- | --- | --- |',
    ...exceptions.map((r) => `| \`${cell(r.command)}\` | ${cell(r.description)} | ${cell(r.exception!.reason)} | ${r.exception!.owner} |`),
    '',
  ].join('\n');
}
