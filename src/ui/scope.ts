/**
 * The project the prompt acts on, as a folder is for a shell: after `use web`, verbs that take a project mean web
 * unless another is named.
 */
import type { StatusView } from '../core/protocol.ts';

export interface Scope { active: string | null; previous: string | null }

export const newScope = (): Scope => ({ active: null, previous: null });

/** Verbs whose project may be left out entirely: anything else after them is already a name or an option. */
const BARE = new Set(['start', 'debug', 'stop', 'restart', 'rebuild', 'test', 'lint', 'build', 'format', 'tasks', 'open', 'reload', 'scripts', 'commands']);
/** Verbs whose first word is the project, followed by other words: it is added unless a known name is already there. */
const LEADING = new Set(['logs', 'task', 'copy', 'browse']);

export function applyScope(line: string, scope: Scope | undefined, status: Pick<StatusView, 'projects' | 'entries'>): string {
  const words = line.trim().split(/\s+/).filter(Boolean);
  const verb = (words[0] ?? '').toLowerCase();
  if (!scope?.active) return line;
  // `agent start claude` on a project's tab opens the agent in that project.
  if (verb === 'agent' && words[1] === 'start' && words.length === 3) return `${words.join(' ')} ${scope.active}`;
  const first = words[1];
  const named = first !== undefined && (first === 'all' || status.projects.some((p) => p.name === first) || status.entries.some((e) => e.name === first));
  const missing = BARE.has(verb) ? first === undefined || first.startsWith('-') : LEADING.has(verb) && !named;
  return missing ? [words[0], scope.active, ...words.slice(1)].join(' ') : line;
}

/** `use <project>` (or `cd`), `use -` back to the previous scope, `use ..` out to the workspace. */
export function use(scope: Scope, target: string | undefined, status: Pick<StatusView, 'projects'>): string {
  if (!target) return scope.active ? `acting on ${scope.active}   (use .. for the whole workspace)` : 'acting on the whole workspace   (use <project>)';
  let next: string | null;
  if (target === '..') next = null;
  else if (target === '-') next = scope.previous;
  else {
    if (!status.projects.some((p) => p.name === target)) throw new Error(`unknown project '${target}': no project here has that name. Known: ${status.projects.map((p) => p.name).join(', ')}. Try: projects to list them, or projects add <folder>`);
    next = target;
  }
  scope.previous = scope.active;
  scope.active = next;
  return next ? `acting on ${next}` : 'acting on the whole workspace';
}

export function promptFor(scope: Scope, status: Pick<StatusView, 'root' | 'projects'>): string {
  const p = status.projects.find((x) => x.name === scope.active);
  if (!p) return 'onecrew> ';
  const dir = p.dir.startsWith(status.root) ? p.dir.slice(status.root.length).replace(/^[\\/]/, '') || '.' : p.dir;
  return `onecrew:${p.name} (${dir})> `;
}
