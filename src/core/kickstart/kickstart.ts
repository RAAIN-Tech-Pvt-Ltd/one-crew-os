/**
 * A catalog of capabilities a solo founder or small team may not know to look for (push notifications, store release,
 * sign-in, payments, a pitch deck, a pilot), surfaced by what the project actually is. A recommendation is a checklist:
 * nothing here creates an account, spends money or submits anything, and every step that would is marked for approval.
 * The catalog is data (`catalog.json`, plus the project's own `.onecrew/catalog.json`), so an entry needs no code.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Signal = 'mobile' | 'ios' | 'android' | 'web' | 'business';
export type Approval = 'account' | 'money' | 'submission' | 'outreach';
export interface Step { do: string; approval: Approval | null }
export interface Entry {
  id: string; name: string; for: string; when: Signal[];
  providers: { name: string; url: string }[]; steps: Step[]; notes: string[]; sources: { title: string; url: string }[];
}

const BUILTIN = fileURLToPath(new URL('./catalog.json', import.meta.url));
const read = (p: string): { entries: Entry[]; retrieved?: string } => {
  if (!existsSync(p)) return { entries: [] };
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`catalog ${p} is not valid JSON: ${(e as Error).message}`); }
};

/** The built-in entries, then the project's own; an entry of the same id in the project replaces the built-in one. */
export function loadCatalog(root: string): Entry[] {
  const own = read(join(root, '.onecrew', 'catalog.json')).entries;
  const byId = new Map(read(BUILTIN).entries.map((e) => [e.id, e]));
  for (const e of own) byId.set(e.id, e);
  return [...byId.values()];
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'Pods', 'vendor', 'venv']);
const WEB_DEPS = /^(next|react|react-dom|vue|nuxt|svelte|@sveltejs\/kit|@angular\/core|express|fastify|koa|hono|astro|remix|@remix-run\/node|rails|django|flask)$/;
const MOBILE_DEPS = /^(react-native|expo|@capacitor\/core|@ionic\/core|nativescript)$/;

/** What the project is, from its files: manifests and platform folders down to three levels. */
export function detectSignals(rootDir: string): Signal[] {
  const root = resolve(rootDir);
  const found = new Set<Signal>(['business']);
  const walk = (rel: string, depth: number) => {
    const dir = join(root, rel);
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    const has = (n: string) => names.includes(n);
    if (has('pubspec.yaml')) { found.add('ios'); found.add('android'); }
    if (has('Podfile') || names.some((n) => n.endsWith('.xcodeproj') || n.endsWith('.xcworkspace'))) found.add('ios');
    if (has('AndroidManifest.xml') || (has('build.gradle') || has('build.gradle.kts')) && /com\.android\.(application|library)/.test(readText(join(dir, has('build.gradle') ? 'build.gradle' : 'build.gradle.kts')))) found.add('android');
    if (has('package.json')) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: object; devDependencies?: object };
        for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
          if (MOBILE_DEPS.test(dep)) { found.add('ios'); found.add('android'); }
          if (WEB_DEPS.test(dep)) found.add('web');
        }
      } catch { /* not valid JSON: no signal */ }
    }
    if (has('index.html') || has('manage.py') || (has('Gemfile') && /rails/.test(readText(join(dir, 'Gemfile'))))) found.add('web');
    if (depth > 0) for (const n of names) if (!n.startsWith('.') && !SKIP.has(n) && isDir(join(dir, n))) walk(join(rel, n), depth - 1);
  };
  walk('', 3);
  if (found.has('ios') || found.has('android')) found.add('mobile');
  return [...found];
}
const readText = (p: string): string => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Only the entries one of whose signals the project has; never the whole catalog. */
export const relevant = (entries: Entry[], signals: Signal[]): Entry[] => entries.filter((e) => e.when.some((s) => signals.includes(s)));

const NEEDS: Record<Approval, string> = {
  account: 'creates an external account: you do it, or approve the agent doing it with credentials you provide',
  money: 'spends money: needs your explicit approval',
  submission: 'submits something to a store or reviewer: needs your explicit approval',
  outreach: 'contacts other people: needs your explicit approval',
};

export function checklist(e: Entry): string {
  return `# ${e.name}

${e.for}

Providers: ${e.providers.map((p) => `[${p.name}](${p.url})`).join(', ')}

## Steps

${e.steps.map((s, i) => `- [ ] ${i + 1}. ${s.do}${s.approval ? ` **Needs your approval: this ${NEEDS[s.approval]}.**` : ''}`).join('\n')}

## Notes

${e.notes.map((n) => `- ${n}`).join('\n') || '- none'}

## Sources

${e.sources.map((s) => `- [${s.title}](${s.url})`).join('\n')}
`;
}

export const KICKSTART_HELP = `onecrew kickstart   the capabilities that fit this project (push notifications, store release, sign-in, payments, a pitch deck, a pilot)
onecrew kickstart all   the whole catalog
onecrew kickstart show <id>   what it is for, providers, the steps and the sources
onecrew kickstart plan <id>   write the steps as a checklist in .onecrew/kickstart/<id>.md; nothing is set up, bought or submitted`;

export function kickstartCommand(args: string[], rootDir: string, out: (t: string) => void): number {
  const root = resolve(rootDir);
  const catalog = loadCatalog(root);
  const [sub = '', id = ''] = args;
  if (sub === '' || sub === 'all') {
    const signals = detectSignals(root);
    const shown = sub === 'all' ? catalog : relevant(catalog, signals);
    out(sub === 'all' ? `${catalog.length} capabilities in the catalog:` : `This project looks like: ${signals.filter((s) => s !== 'business').join(', ') || 'no mobile or web signals'}. Capabilities that fit:`);
    for (const e of shown) out(`  ${e.id.padEnd(20)} ${e.name}: ${e.for}`);
    if (!shown.length) out('  none');
    out('Details: onecrew kickstart show <id>. Nothing is set up for you; each step that creates an account, spends money or submits something is marked for your approval.');
    return 0;
  }
  const entry = catalog.find((e) => e.id === id);
  if ((sub === 'show' || sub === 'plan') && !entry) { out(`no capability '${id}'; onecrew kickstart all lists them`); return 2; }
  if (sub === 'show') { for (const l of checklist(entry!).split('\n')) out(l); return 0; }
  if (sub === 'plan') {
    const file = join(root, '.onecrew', 'kickstart', `${entry!.id}.md`);
    if (existsSync(file)) { out(`${file} exists already; left alone.`); return 0; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, checklist(entry!));
    out(`wrote ${file}. Work through it with your coding agent, step by step; the steps marked for approval wait for you.`);
    return 0;
  }
  out(KICKSTART_HELP);
  return 2;
}
