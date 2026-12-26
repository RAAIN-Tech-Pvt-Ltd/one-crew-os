/**
 * The project board's states, in the order a project moves through them. A team's board has its own names for these,
 * so a config maps each state to a name; a state with no name is one the team does not use and its move is skipped.
 *
 * The order is the forward direction: a move is only proposed to a later status, so an issue QA, release or the
 * customer already owns is never dragged backwards. Going back is a person's explicit act and not this file's.
 */

export type Role =
  | 'backlog' | 'new' | 'inProgress' | 'prReview' | 'rework' | 'readyForQA' | 'qa'
  | 'readyForStaging' | 'staging' | 'readyForRelease' | 'released' | 'dropped';

/** A status as the project names it, and the state it stands for. `role` is absent for a status this code never moves. */
export interface StatusEntry {
  role?: Role;
  name: string;
}

/**
 * The ladder this product starts with. These are the names the owner's own board uses, and setup proposes them; a team
 * with different names maps each state onto one it already has, or creates one. `dropped` is absent because "closed as
 * not planned" has no status on that board; a team that keeps one adds it.
 */
export const DEFAULT_STATUSES: StatusEntry[] = [
  { role: 'backlog', name: 'Backlog' },
  { role: 'new', name: 'New' },
  { role: 'inProgress', name: 'In Progress' },
  { role: 'prReview', name: 'PR Review' },
  { role: 'rework', name: 'Needs Rework' },
  { role: 'readyForQA', name: 'Ready for QA' },
  { role: 'qa', name: 'Testing' },
  { role: 'readyForStaging', name: 'Ready to Release' },
  { role: 'staging', name: 'Ready for Launch' },
  { role: 'readyForRelease', name: 'Launching' },
  { role: 'released', name: 'Released' },
];

export interface BoardConfig {
  project: { owner: string; number: number };
  /** The single-select field on the project; `Status` unless a team renamed it. */
  statusField: string;
  /** The project's statuses in their own order, each with the state it means. */
  statuses: StatusEntry[];
  labels: {
    /** Added when a move sends an issue back for rework, and removed when it leaves. */
    rework: string;
    /** Put on an issue by whoever tested it: it then moves to ready to release. */
    qaPassed: string;
  };
}

export const DEFAULT_LABELS = { rework: 'rework', qaPassed: 'qa-passed' };

/** The name this project uses for a state, if it uses it at all. */
export function statusNamed(config: BoardConfig, role: Role): string | undefined {
  return config.statuses.find((s) => s.role === role)?.name;
}

/** Where a status sits in the forward order; unknown names have no rank and are never moved. */
export function rankOf(config: BoardConfig, name: string): number | undefined {
  const at = config.statuses.findIndex((s) => s.name === name);
  return at < 0 ? undefined : at;
}

/**
 * What is wrong with a mapping against the statuses a project really has. An error is a name the project does not have:
 * the move would be refused by GitHub at the first event instead of at setup, where a person can fix it. A note is a
 * state left unmapped, which only means its move is skipped.
 */
export function validateStatuses(config: BoardConfig, live: readonly string[] | null): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const roles = new Set<Role>();
  for (const s of config.statuses) {
    if (seen.has(s.name)) errors.push(`status '${s.name}' is listed twice`);
    seen.add(s.name);
    if (s.role && roles.has(s.role)) errors.push(`the state '${s.role}' is mapped twice`);
    if (s.role) roles.add(s.role);
  }
  if (live) {
    for (const s of config.statuses) {
      if (!live.includes(s.name)) {
        errors.push(`status '${s.name}'${s.role ? ` (${s.role})` : ''} is not an option of ${config.statusField} on project ${config.project.number}; map it onto one the project has, or create it`);
      }
    }
  }
  for (const required of ['new', 'inProgress', 'prReview', 'readyForQA'] as const) {
    if (!roles.has(required)) notes.push(`the state '${required}' has no status, so its move is skipped`);
  }
  return { errors, notes };
}

/** The moves a state allows next, for `board status`: what an event would have to be to move it. */
export function nextMoves(config: BoardConfig, name: string): { to: string; how: string }[] {
  const rank = rankOf(config, name);
  if (rank === undefined) return [];
  const ahead = config.statuses.filter((_, i) => i > rank);
  const out: { to: string; how: string }[] = [];
  const how: Partial<Record<Role, string>> = {
    inProgress: 'someone starts its work item',
    prReview: 'a pull request is opened ready for review',
    rework: 'a required check fails on the pull request',
    readyForQA: 'checks pass and the review approves, or the pull request merges',
    qa: 'QA starts',
    readyForStaging: 'QA passes, said with the qa-passed label',
    staging: 'the staging deploy succeeds',
    readyForRelease: 'staging is verified',
    released: 'the release is published: onecrew board release <tag>',
    dropped: 'the issue is closed as not planned',
  };
  for (const s of ahead) {
    if (s.role && how[s.role]) out.push({ to: s.name, how: how[s.role]! });
  }
  return out;
}
