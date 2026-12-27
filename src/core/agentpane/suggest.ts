/**
 * The commands an agent tab suggests: the ones each coding agent offers in its own terminal, labelled as such, and the
 * product's own. Claude's are answered in the conversation; another program's run behind the tab where it has a
 * subcommand for them. `window` opens a program's full screen in a separate window.
 */
import type { PaneProvider } from './adapters.ts';
import { subcommand } from './inside.ts';

/** The provider's own slash commands. Taken from each provider's documentation; the watch in scripts/agents keeps the
 * flags current, and these lists are reviewed when a release notes a change to them. */
export const VENDOR_COMMANDS: Record<PaneProvider, string[]> = {
  claude: ['/clear', '/compact', '/context', '/cost', '/usage', '/model', '/resume', '/rewind', '/review', '/security-review', '/init', '/memory', '/permissions', '/mcp', '/agents', '/hooks', '/config', '/doctor', '/export', '/add-dir', '/status', '/help'],
  codex: ['/new', '/compact', '/model', '/approvals', '/review', '/diff', '/mention', '/init', '/mcp', '/status', '/resume', '/help'],
  gemini: ['/chat', '/memory', '/tools', '/mcp', '/stats', '/clear', '/compress', '/model', '/auth', '/theme', '/help'],
  opencode: ['/new', '/sessions', '/models', '/mcp', '/compact', '/connect', '/help'],
};

/** The product's own slash commands, which the Agents tab runs itself. */
export const OWN_SLASH = ['/help', '/clear', '/new', '/resume', '/delete', '/model', '/kind', '/mode', '/handover', '/switch', '/copy', '/thinking', '/usage', '/status', '/permissions', '/review', '/login', '/logout', '/plan-with', '/implement-with', '/review-with', '/stages', '/staged'];

const ABOUT: Record<string, string> = {
  '/plan-with': 'route of the plan stage', '/implement-with': 'route of the implement stage', '/review-with': 'route of the review stage', '/stages': 'show the stage routes', '/staged': 'plan, implement, review one request',
  '/help': 'what can be typed here', '/clear': 'start a fresh session', '/new': 'start a fresh session', '/resume': 'list sessions, or open one', '/delete': 'delete a session, after asking', '/model': 'choose the model', '/switch': 'carry this conversation on with another account', '/copy': 'copy the last reply', '/kind': 'the kind of work the next request is', '/mode': 'whether a task may go to another agent', '/handover': 'give a task to another agent, and get the result back', '/thinking': 'how hard it thinks',
  '/usage': 'this account\'s limits, from its provider', '/status': 'this account and session', '/permissions': 'what it may do', '/review': 'review uncommitted changes', '/login': 'sign this account in', '/logout': 'sign this account out',
  '/compact': 'shorten the conversation', '/context': 'what fills the context', '/cost': 'cost of this session', '/rewind': 'go back to an earlier point', '/security-review': 'security pass on the changes', '/init': 'write the project instructions file',
  '/memory': 'edit what it remembers', '/mcp': 'tool servers', '/agents': 'its sub-agents', '/hooks': 'its hooks', '/config': 'its settings', '/doctor': 'check its installation', '/export': 'save the conversation', '/add-dir': 'let it see another folder',
  '/approvals': 'what it asks before doing', '/diff': 'show the changes', '/mention': 'point it at a file', '/chat': 'saved conversations', '/tools': 'tools it has', '/stats': 'usage of this session', '/compress': 'shorten the conversation', '/auth': 'how it signs in', '/theme': 'its colours',
};

/** Where a command runs: here, in the conversation (the program reported it), or only in the program's full screen. */
export type SlashWhere = 'here' | 'conversation' | 'window';
export interface Slash { name: string; about: string; where: SlashWhere; /** Shown in place of the name, when the name is the whole line. */ label?: string }

/** Every slash command for a provider: ours, those the program itself reported for this account, then its documented ones. */
export function slashList(provider: PaneProvider, reported: readonly string[] = []): Slash[] {
  const found = new Map<string, Slash>();
  const add = (name: string, where: SlashWhere) => { if (!found.has(name)) found.set(name, { name, about: ABOUT[name] ?? (where === 'conversation' ? `${provider} command or skill` : `${provider} command`), where }); };
  for (const n of OWN_SLASH) add(n, 'here');
  for (const n of reported) add(n.startsWith('/') ? n : `/${n}`, 'conversation');
  for (const n of VENDOR_COMMANDS[provider]) add(n, provider === 'claude' ? 'conversation' : subcommand(provider, n, []) ? 'here' : 'window');
  return [...found.values()];
}

export const slashCommands = (provider: PaneProvider, reported: readonly string[] = []): string[] => slashList(provider, reported).map((c) => c.name);

/** The state of a session, from what its transcript says. */
export function stateOf(lines: string[], busy: boolean): { state: string; steps: number; tests?: 'passed' | 'failed' } {
  const run = [...lines].reverse().map((l) => l.trimStart()).find((l) => l.startsWith('-- tests '));
  const tests = run ? (run.startsWith('-- tests passed') ? 'passed' as const : 'failed' as const) : undefined;
  return { ...endOf(lines, busy), ...(tests ? { tests } : {}) };
}

function endOf(lines: string[], busy: boolean): { state: string; steps: number } {
  const steps = lines.filter((l) => /^(> |● )/.test(l)).length;
  if (busy) return { state: 'answering', steps };
  const last = [...lines].reverse().find((l) => l.startsWith('-- ') && !l.startsWith('-- tests '));
  if (last?.startsWith('-- failed')) return { state: 'failed', steps };
  if (last === '-- done') return { state: 'done', steps };
  return { state: lines.length ? 'idle' : 'new', steps };
}

/** The sub-agents a session started, each with the lines said under it. */
export function subAgentsOf(transcript: readonly string[]): { title: string; lines: string[] }[] {
  const found: { title: string; lines: string[] }[] = [];
  let open: { title: string; lines: string[] } | null = null;
  for (const l of transcript) {
    const start = /^> (?:Task|Agent) (.+)$/.exec(l);
    if (start) { open = { title: start[1]!, lines: [l] }; found.push(open); } else if (open && l.startsWith('    ')) open.lines.push(l); else if (l.trim()) open = null;
  }
  return found;
}
