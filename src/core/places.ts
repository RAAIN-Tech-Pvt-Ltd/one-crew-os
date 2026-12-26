/**
 * The places of the product: the same names, in the same order, in the terminal's menu and in the web app's. A place
 * holds a few parts; a part names the web page and the terminal screen that show it. Both menus, both searches and the
 * typed `tab <name>` are made from this list, so a part is added once. Pure: the web app is built with it.
 */
export interface Part {
  id: string;
  title: string;
  /** The page of the web app that shows it. */
  path?: string;
  /** The screen of the terminal that shows it, and the command whose answer that screen opens on. */
  screen?: string;
  section?: string;
  /** Other commands whose answers belong to this part; the terminal shows them under the first. */
  also?: readonly string[];
  /** Words a search finds it by. */
  words?: string;
}

export interface Place {
  id: PlaceId;
  title: string;
  /** What the place is for, in a line. */
  about: string;
  parts: readonly Part[];
}

export const PLACE_IDS = ['inbox', 'agents', 'work', 'projects', 'code', 'company', 'settings'] as const;
export type PlaceId = (typeof PLACE_IDS)[number];

export const PLACES: readonly Place[] = [
  { id: 'inbox', title: 'Inbox', about: 'Everything that waits for you', parts: [
    { id: 'inbox', title: 'Inbox', path: '/inbox', screen: '', words: 'home findings review approve waiting' },
  ] },
  { id: 'agents', title: 'Agents', about: 'Your conversations with coding agents', parts: [
    { id: 'sessions', title: 'Sessions', path: '/agents', screen: 'agents', words: 'coding agents chat approvals rules claude codex gemini opencode context history' },
  ] },
  { id: 'work', title: 'Work', about: 'What to do next, and what runs by itself', parts: [
    { id: 'tasks', title: 'Tasks', path: '/work', screen: '+work', section: 'work list', also: ['resume'], words: 'work map items claim board next handoff' },
    { id: 'documents', title: 'Documents', path: '/documents', screen: '+work', section: 'company documents list', words: 'files folders policies handbook knowledge open edit' },
    { id: 'jobs', title: 'Scheduled jobs', path: '/jobs', screen: '+work', section: 'schedule list', also: ['schedule template list'], words: 'automations schedule templates' },
    { id: 'runs', title: 'Runs', path: '/agent-runs', screen: '+work', section: 'runs', also: ['schedule history 20', 'usage report --by task,account --only-task schedule:*'], words: 'agent runs history usage' },
  ] },
  { id: 'projects', title: 'Projects', about: 'Start, stop and watch your apps and services', parts: [
    { id: 'projects', title: 'Projects', path: '/projects', screen: '+projects', words: 'start stop logs services shell' },
  ] },
  { id: 'code', title: 'Code', about: 'From a change to a release', parts: [
    { id: 'changes', title: 'Changes', path: '/git', screen: '+git', section: '', also: ['git diff', 'git log 30', 'git branches', 'review'], words: 'git commit push history branches diff' },
    { id: 'pulls', title: 'Pull requests', path: '/pulls', screen: '+git', section: 'pr list', also: ['board overview'], words: 'github issues reviews board' },
    { id: 'tests', title: 'Tests', path: '/qa', screen: '+quality', section: 'tests list', also: ['tests history', 'tests report'], words: 'qa test cases browser evidence live run' },
    { id: 'checks', title: 'Checks', path: '/quality', screen: '+quality', section: '', also: ['standards check', 'audit', 'governance', 'watch'], words: 'quality audit security governance findings' },
    { id: 'releases', title: 'Releases', path: '/pipeline', screen: '+release', section: 'release status', also: ['release'], words: 'version deploy staging production environments go no-go ci cd' },
  ] },
  { id: 'company', title: 'Company', about: 'People, decisions and the assistants that work for you', parts: [
    { id: 'people', title: 'People', path: '/people', screen: '+company', section: 'company people list', words: 'employees team onboarding' },
    { id: 'decisions', title: 'Decisions', path: '/decisions', screen: '+company', section: 'company decision list', words: 'approve propose' },
    { id: 'assistants', title: 'Assistants', path: '/roles', screen: '+roles', section: 'role list', words: 'roles ceo cto role assistants' },
    { id: 'briefings', title: 'Reports', path: '/briefings', screen: '+roles', section: 'inbox --all', words: 'briefings results inbox history' },
    { id: 'spending', title: 'Spending', path: '/runs', screen: '+company', section: 'role spend', also: ['role runs'], words: 'budget cost runs' },
    { id: 'posts', title: 'Posts', path: '/posts', screen: '+company', section: 'social list', words: 'social media calendar publish linkedin x' },
  ] },
  { id: 'settings', title: 'Settings', about: 'Connections, models and how this workspace behaves', parts: [
    { id: 'general', title: 'General', path: '/settings', screen: '+settings', section: 'config list', words: 'config preferences workspace' },
    { id: 'access', title: 'Access', path: '/access', screen: '+settings', section: 'company access show', words: 'permissions who can open rules drive staff records backups leaving offboarding' },
    { id: 'connections', title: 'Connections', path: '/connections', screen: '+settings', section: 'account', also: ['company connector list', 'chat instructions'], words: 'github slack google drive integrations accounts' },
    { id: 'models', title: 'Models', path: '/models', screen: '+settings', section: 'models', words: 'routing presets providers' },
    { id: 'server', title: 'Server', path: '/server', screen: '+settings', section: 'host status', words: 'company server host self-hosted connect' },
    { id: 'setup', title: 'Setup', path: '/setup', screen: '+settings', section: '', words: 'set up configure first run' },
  ] },
];

/** Web addresses that changed place; an old link still opens what it named. */
export const MOVED: Readonly<Record<string, string>> = { '/releases': '/pipeline' };

export const placeOf = (id: string): Place => PLACES.find((p) => p.id === id)!;

/** The place and part a web page belongs to. */
export function atPath(path: string): { place: Place; part: Part } | undefined {
  for (const place of PLACES) for (const part of place.parts) if (part.path === path) return { place, part };
  return undefined;
}

/** The place and part a terminal screen belongs to: the part whose command is open, else the first on that screen. */
export function atScreen(screen: string, section = ''): { place: Place; part: Part } | undefined {
  let first: { place: Place; part: Part } | undefined;
  for (const place of PLACES) {
    for (const part of place.parts) {
      if (part.screen !== screen) continue;
      if ((part.section ?? '') === section || part.also?.includes(section)) return { place, part };
      first ??= { place, part };
    }
  }
  return first;
}

/** Where the product a person looks at runs. It decides what a click changes, so it is shown as a coloured badge. */
export type Where = 'local' | 'connected' | 'server';
export interface WhereBadge { kind: Where; label: string; /** One word, for a narrow screen. */ short: string; /** What it means, for a tooltip. */ about: string }

export function whereBadge(o: { server?: string; connectedTo?: string }): WhereBadge {
  const host = (address: string): string => { try { return new URL(address).host; } catch { return address; } };
  if (o.server !== undefined) return { kind: 'server', short: 'Server', label: `Server${o.server ? ` · ${host(o.server)}` : ''}`, about: 'You are on the company server: what you change here is shared with your company.' };
  if (o.connectedTo) return { kind: 'connected', short: 'Connected', label: `Local · connected to ${host(o.connectedTo)}`, about: `You are on your own computer, connected to the company server ${host(o.connectedTo)}.` };
  return { kind: 'local', short: 'Local', label: 'Local', about: 'You are on your own computer. Nothing here is on a company server.' };
}
