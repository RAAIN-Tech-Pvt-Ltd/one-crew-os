/**
 * Risk tiers for a shell command, and the approval gate that enforces them. A command is split on `&&`, `||`, `;` and
 * `|`, each part is judged, and the highest tier wins. Anything not recognized is treated as a change (medium), never as
 * safe. The gate fails closed: with nobody to ask, a command that needs approval is refused.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact } from './agentops/failures.ts';

export type Tier = 'low' | 'medium' | 'high';
export type Reversible = 'yes' | 'no' | 'unknown';

export interface Assessment {
  tier: Tier;
  /** What the command does, in words. */
  what: string;
  /** Why it has this tier. */
  reasons: string[];
  reversible: Reversible;
  /** What it touches, as far as the text says. */
  affected: string[];
  alternatives: string[];
}

interface Rule { re: RegExp; tier: Tier; what: string; reversible: Reversible; alternative?: string }

const ORDER: Record<Tier, number> = { low: 0, medium: 1, high: 2 };

// Judged part by part; the first matching rule of the highest tier wins, so high rules are listed before medium and low.
const RULES: Rule[] = [
  { re: /\brm\s+(?:-[a-z]*[rf][a-z]*(?:\s+|$)|--recursive(?:\s+|$)|--force(?:\s+|$))+/i, tier: 'high', what: 'Deletes files or folders recursively or by force', reversible: 'no', alternative: 'Delete one named file, or move it to a trash folder first.' },
  { re: /\brm\b[^|;&]*\s(?:\/|~|\*|\.\s|\.\.)/, tier: 'high', what: 'Deletes from a root, home, parent or wildcard path', reversible: 'no', alternative: 'Name the exact files to delete.' },
  { re: /\bgit\s+push\b[^|;&]*(?:--force\b|--force-with-lease|\s-f\b|\s\+\S)/, tier: 'high', what: 'Rewrites published history on the remote', reversible: 'no', alternative: 'Push normally, or open a new branch.' },
  { re: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|restore\s+\.|branch\s+-D|stash\s+(?:drop|clear))/, tier: 'high', what: 'Discards work that git cannot bring back', reversible: 'no', alternative: 'Commit or stash first, then discard.' },
  { re: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from\s+\w+\s*(?:;|$))/i, tier: 'high', what: 'Destroys database data or removes rows without a condition', reversible: 'no', alternative: 'Take a backup, and delete with a WHERE clause.' },
  { re: /\b(?:terraform\s+(?:apply|destroy)|kubectl\s+(?:delete|apply|replace|scale)|helm\s+(?:install|upgrade|uninstall|rollback)|pulumi\s+(?:up|destroy))\b/, tier: 'high', what: 'Changes live infrastructure', reversible: 'unknown', alternative: 'Run the plan or dry run (terraform plan, kubectl diff) first.' },
  { re: /\b(?:npm|pnpm|yarn)\s+publish\b|\bdocker\s+push\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgh\s+release\s+create\b|\bvercel\s+--prod\b|\bnetlify\s+deploy\b[^|;&]*--prod|\bfirebase\s+deploy\b|\bgit\s+push\b[^|;&]*\btags?\b/, tier: 'high', what: 'Publishes or deploys', reversible: 'no', alternative: 'Run the publish step with --dry-run first.' },
  { re: /\bsudo\b|\bsu\s+-?\s*\w*|\bchmod\s+-R\b|\bchown\s+-R\b|\bmkfs\b|\bdd\s+if=|>\s*\/dev\/(?:sd|nvme|disk)/, tier: 'high', what: 'Acts with elevated rights or on a disk or tree of permissions', reversible: 'no', alternative: 'Do it without elevated rights, on one named path.' },
  { re: /(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, tier: 'high', what: 'Runs a script downloaded in the same command, unread', reversible: 'no', alternative: 'Download it, read it, then run it.' },
  { re: /\b(?:cat|less|more|head|tail|cp|scp|rsync|curl|base64)\b[^|;&]*(?:\.env\b(?!(?:\.[\w-]+)*\.(?:example|sample|template|dist)(?![\w.-]))|id_rsa|id_ed25519|\.ssh\/|\.aws\/credentials|\.npmrc|\.netrc|\.pgpass|credentials\.json)|\b(?:printenv|env)\s*$/, tier: 'high', what: 'Reads or sends credentials or sensitive files', reversible: 'no', alternative: 'Read the one setting you need, not the whole file.' },
  { re: /\b(?:aws|gcloud|az)\b[^|;&]*\b(?:delete|terminate|destroy|rm|remove)\b|\bssh-keygen\b|\bpasswd\b|\bgpg\b[^|;&]*--delete/, tier: 'high', what: 'Deletes cloud resources, or changes keys and passwords', reversible: 'no', alternative: 'List what would be removed first.' },
  { re: /\bmigrate\b[^|;&]*(?:--(?:force|reset)|:reset|:rollback|down)\b|\b(?:prisma\s+migrate\s+reset|db:drop|rails\s+db:reset|alembic\s+downgrade)\b/i, tier: 'high', what: 'Runs a destructive database migration', reversible: 'no', alternative: 'Back up first and run the migration against a copy.' },

  { re: /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|update|upgrade|remove|rm|uninstall|link)\b|\bpip3?\s+(?:install|uninstall)\b|\buv\s+(?:add|pip\s+install|sync)\b|\b(?:apt|apt-get|brew|choco|winget|scoop)\s+(?:install|upgrade|remove|uninstall)\b|\bcargo\s+(?:add|install|update)\b|\bgo\s+(?:get|install|mod\s+tidy)\b|\bgem\s+install\b|\bcomposer\s+(?:require|install|update)\b|\bdotnet\s+(?:add|restore)\b/, tier: 'medium', what: 'Installs, updates or removes dependencies', reversible: 'yes', alternative: 'Review the lockfile change before keeping it.' },
  { re: /\bgit\s+(?:commit|push|merge|rebase|cherry-pick|tag|checkout\s+-b|switch|stash|pull|apply|am|revert|add|rm|mv|config)\b/, tier: 'medium', what: 'Changes the git repository or its settings', reversible: 'yes', alternative: 'Use git status and git diff first.' },
  { re: /\bfind\b.*\s-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)\b/, tier: 'medium', what: 'Runs a command on, deletes or writes what a search finds', reversible: 'unknown', alternative: 'Run the search alone first and read what it finds.' },
  { re: /\bsed\s+(?:-[a-z]*i|--in-place)|\bperl\s+-[a-z]*i|\b(?:mv|cp|ln|mkdir|touch|tee|truncate|rm|patch|install|unzip|tar\s+-?x)\b|(?:^|[^>0-9&])>{1,2}\s*[^\s&>|]|\bnpm\s+(?:config|set)\b|\bprettier\b[^|;&]*--write|\beslint\b[^|;&]*--fix|\b(?:gofmt|black|ruff\s+format|cargo\s+fmt)\b/, tier: 'medium', what: 'Creates, changes or moves files', reversible: 'yes', alternative: 'Run it on a copy, or with git diff ready to review.' },
  { re: /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:build|generate|codegen|format|migrate|start|dev|serve|seed|prepare|release|version)\b|\bmake\b|\bnpx\b|\bdocker(?:-compose|\s+compose)?\s+(?:up|build|run|exec|pull|start)\b|\b(?:prisma|knex|alembic|rails|django-admin|manage\.py)\b/, tier: 'medium', what: 'Builds, generates, migrates or starts something that changes the workspace', reversible: 'unknown', alternative: 'Read the script it runs first.' },

  { re: /^\s*(?:(?:[A-Za-z_]+=\S+\s+)*)(?:ls|dir|cat|head|tail|less|more|grep|rg|ag|find|fd|wc|sort|uniq|diff|cmp|stat|file|tree|pwd|echo|printf|which|where|type|whoami|date|uname|hostname|id|true|false|test|\[|node\s+(?:--test|--check|-v|--version)|tsc\s+--noEmit|python3?\s+-m\s+(?:pytest|unittest)|pytest|go\s+(?:test|vet|list|version|env)|cargo\s+(?:test|check|clippy|doc|metadata|tree)|dotnet\s+(?:test|--info|--version)|mvn\s+(?:test|verify)|gradle\w*\s+(?:test|check)|npm\s+(?:test|t|run\s+(?:test|lint|typecheck|check)|ls|list|view|outdated|audit|-v|--version)|pnpm\s+(?:test|lint|typecheck|ls|list)|yarn\s+(?:test|lint|typecheck)|git\s+(?:status|log|diff|show|branch|remote|fetch|blame|rev-parse|ls-files|ls-remote|describe|shortlog|grep|reflog)|gh\s+(?:issue|pr|run|repo)\s+(?:list|view|status|checks|diff)|onecrew\s+(?:status|next|resume|standards\s+check|check|scripts|devices|dev|risk|watch|usage\s+(?:report|outcomes)))(?:\s|$)/, tier: 'low', what: 'Reads, searches or runs ordinary checks', reversible: 'yes' },
];

/**
 * The commands of a line, cut at the separators the shell itself acts on: one inside quotes or after a backslash is text,
 * such as the `|` of a jq filter. Command substitution runs even in double quotes, so what it holds is judged as well.
 * Quotes that never close are not trusted: the line is then cut at every separator.
 */
function splitParts(command: string): string[] {
  const parts: string[] = [], inner: string[] = [];
  let part = '', quote = '';
  const end = (): void => { parts.push(part); part = ''; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === '\\' && quote !== "'") { part += c + (command[++i] ?? ''); continue; }
    if (quote !== "'" && (c === '`' || ((c === '$' || (!quote && /[<>]/.test(c))) && command[i + 1] === '('))) {
      const from = c === '`' ? i + 1 : i + 2;
      let to = from;
      if (c === '`') to = command.indexOf('`', from);
      else for (let depth = 1; to < command.length; to++) { if (command[to] === '(') depth++; else if (command[to] === ')' && --depth === 0) break; }
      if (to < 0 || to >= command.length) return loose(command);
      inner.push(command.slice(from, to));
      part += command.slice(i, to + 1);
      i = to;
      continue;
    }
    if (quote) { if (c === quote) quote = ''; part += c; continue; }
    if (c === '"' || c === "'") { quote = c; part += c; continue; }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && command[i + 1] === '&')) { end(); if (command[i + 1] === c) i++; continue; }
    // A single & starts the next command too; in >& and &> it is a redirection.
    if (c === '&' && command[i - 1] !== '>' && command[i + 1] !== '>') { end(); continue; }
    part += c;
  }
  if (quote) return loose(command);
  end();
  return [...parts, ...inner.flatMap(splitParts)].map((p) => p.trim()).filter(Boolean);
}
const loose = (command: string): string[] => command.split(/&&|\|\||;|\n|\|/).map((p) => p.trim()).filter(Boolean);

/** The path-like words in a command, for the "what is affected" line. */
const affectedOf = (part: string): string[] => (part.match(/(?:^|\s)((?:\.{0,2}\/|~\/|[\w.-]+\/)[^\s;|&"']*|[\w.-]+\.\w{1,6})(?=\s|$)/g) ?? []).map((m) => m.trim()).slice(0, 6);

function judge(part: string): { rule?: Rule; tier: Tier } {
  let best: { rule?: Rule; tier: Tier } = { tier: 'low' };
  let matched = false;
  for (const rule of RULES) {
    if (!rule.re.test(part)) continue;
    // A low rule only counts when nothing higher matched; a command like `cat x > y` is a write.
    matched = true;
    if (ORDER[rule.tier] > ORDER[best.tier] || !best.rule) best = { rule, tier: rule.tier };
    if (rule.tier === 'high') break;
  }
  if (!matched) return { tier: 'medium' };
  return best;
}

export function assessCommand(command: string): Assessment {
  // A pipe into a shell is only visible across the whole command, so high-risk rules also run on the unsplit text.
  const wholeHigh = RULES.find((r) => r.tier === 'high' && r.re.test(command));
  const parts = [...splitParts(command), ...(wholeHigh && splitParts(command).length > 1 ? [command] : [])];
  if (!parts.length) return { tier: 'low', what: 'Nothing to run', reasons: ['the command is empty'], reversible: 'yes', affected: [], alternatives: [] };
  let tier: Tier = 'low';
  let reversible: Reversible = 'yes';
  const whats: [Tier, string][] = [];
  const reasons: string[] = [];
  const alternatives: string[] = [];
  const affected: string[] = [];
  for (const part of parts) {
    const j = judge(part);
    if (!j.rule) {
      reasons.push(`'${redact(part).slice(0, 60)}' is not a command onecrew recognizes, so it is treated as a change`);
      whats.push(['medium', 'Runs a command that may change things']);
      reversible = reversible === 'no' ? 'no' : 'unknown';
    } else {
      whats.push([j.tier, j.rule.what]);
      if (j.tier !== 'low') reasons.push(`'${redact(part).slice(0, 60)}': ${j.rule.what.toLowerCase()}`);
      if (j.rule.alternative) alternatives.push(j.rule.alternative);
      if (j.rule.reversible === 'no') reversible = 'no';
      else if (j.rule.reversible === 'unknown' && reversible !== 'no') reversible = 'unknown';
    }
    if (ORDER[j.tier] > ORDER[tier]) tier = j.tier;
    affected.push(...affectedOf(part));
  }
  if (tier === 'low') reasons.push('only reads, searches or runs ordinary checks');
  return { tier, what: [...new Set(whats.filter(([t]) => t === tier).map(([, w]) => w))].join('; '), reasons, reversible, affected: [...new Set(affected)], alternatives: [...new Set(alternatives)] };
}

/** Approve, reject, ask for a different command, or stop the whole session. */
export type Answer = 'approve' | 'reject' | 'modify' | 'cancel';

export interface Policy {
  /** Commands a person authorized in advance, as exact commands or prefixes ending in `*`. A high-risk command is never matched by a policy. */
  allow?: string[];
}

export interface Decision { allowed: boolean; assessment: Assessment; answer: Answer | 'policy' | 'not-needed' | 'no-one-to-ask'; reason: string }

const matches = (command: string, pattern: string): boolean => (pattern.endsWith('*') ? command.startsWith(pattern.slice(0, -1)) : command === pattern);

export interface GateDeps {
  policy?: Policy;
  /** Asks a person. Absent when nobody is there; a command that needs approval is then refused. */
  ask?: (command: string, assessment: Assessment) => Promise<Answer> | Answer;
  /** Called with every decision that involved a person, a policy or a refusal. */
  record?: (entry: ApprovalEntry) => void;
  now?: () => number;
  /** Who or what is asking, for the record. */
  actor?: string;
}

export interface ApprovalEntry { at: string; command: string; tier: Tier; reversible: Reversible; answer: Decision['answer']; allowed: boolean; actor: string; reason: string }

/** Decides whether a command may run. Low risk needs nothing; medium is allowed by policy; high always needs a person. */
export async function gateCommand(command: string, deps: GateDeps = {}): Promise<Decision> {
  const assessment = assessCommand(command);
  const note = (d: Decision): Decision => {
    if (d.answer !== 'not-needed') deps.record?.({ at: new Date((deps.now ?? Date.now)()).toISOString(), command: redact(command).slice(0, 500), tier: assessment.tier, reversible: assessment.reversible, answer: d.answer, allowed: d.allowed, actor: deps.actor ?? 'unknown', reason: d.reason });
    return d;
  };
  if (assessment.tier === 'low') return { allowed: true, assessment, answer: 'not-needed', reason: 'low risk' };
  if (assessment.tier === 'medium' && deps.policy?.allow?.some((p) => matches(command, p))) return note({ allowed: true, assessment, answer: 'policy', reason: 'allowed in advance by a workspace policy' });
  if (!deps.ask) return note({ allowed: false, assessment, answer: 'no-one-to-ask', reason: `${assessment.tier}-risk command needs approval and nobody is available to give it: ${assessment.what}` });
  const answer = await deps.ask(command, assessment);
  return note({ allowed: answer === 'approve', assessment, answer, reason: answer === 'approve' ? 'approved by a person' : `not approved (${answer})` });
}

/** The prompt text: what, why, what is affected, whether it can be undone, the exact command and the alternatives. */
/** More reasons than this say nothing new, and push the question off the screen. */
const WHYS = 3;
export function renderPrompt(command: string, a: Assessment): string[] {
  return [
    `${a.tier.toUpperCase()} risk: ${a.what}`,
    ...a.reasons.slice(0, WHYS).map((r) => `  why:          ${r}`),
    ...(a.reasons.length > WHYS ? [`  why:          and ${a.reasons.length - WHYS} more like it`] : []),
    `  affected:     ${a.affected.length ? a.affected.join(', ') : 'not stated in the command'}`,
    `  reversible:   ${a.reversible}`,
    `  command:      ${redact(command)}`,
    ...(a.alternatives.length ? [`  instead:      ${a.alternatives.join(' ')}`] : []),
    '  answers:      approve, reject, modify, cancel',
  ];
}

/** Appends one line per decision, so the record cannot be rewritten by a later write. */
export function appendApproval(file: string, entry: ApprovalEntry): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

export function readApprovals(file: string): ApprovalEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ApprovalEntry]; } catch { return []; } });
}

export const RISK_HELP = `onecrew risk <command>      the risk tier of a command, what it affects and whether it can be undone
onecrew risk log            the approvals and refusals recorded in this workspace
A command is low, medium or high. Low needs nothing; medium is allowed only when a policy names it; high always needs a person.`;

export function riskCommand(args: string[], file: string, out: (t: string) => void): number {
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  if (rest[0] === 'log') {
    const entries = readApprovals(file);
    if (json) { out(JSON.stringify(entries, null, 2)); return 0; }
    if (!entries.length) out('No approvals or refusals recorded.');
    for (const e of entries) out(`${e.at}  ${e.tier.padEnd(6)} ${e.allowed ? 'allowed ' : 'refused '} ${e.answer.padEnd(13)} ${e.command}`);
    return 0;
  }
  const command = rest.join(' ').trim();
  if (!command) { out(RISK_HELP); return 2; }
  const a = assessCommand(command);
  if (json) { out(JSON.stringify(a, null, 2)); return 0; }
  for (const l of renderPrompt(command, a)) out(l);
  return 0;
}
