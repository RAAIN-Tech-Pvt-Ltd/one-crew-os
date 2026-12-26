/**
 * `onecrew assets init | update | export | video`: the asset commands that write files. `onecrew assets` alone lists
 * what is there. Assets go to the visuals companion when the workspace has one, else to `visuals/` in the project.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { workspacePaths } from '../paths.ts';
import { findWorkspaceRoot, guessCompanion, loadConfig } from '../workspace.ts';
import { conceptSheet, SYMBOLS, writeKit } from './brand.ts';
import type { BrandInput, SymbolId } from './brand.ts';
import { findBrowser } from '../browser.ts';
import { exportImages, renderVideo } from './render.ts';
import { briefPrompt, checkKit, draftFromName, targetsReady, writeCandidates } from './check.ts';
import { spawnSync } from 'node:child_process';

export const ASSET_ACTIONS = ['init', 'update', 'export', 'video', 'concepts', 'check', 'draft', 'brief'];

export const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'brand';

/** A repository whose own generator checks `brand-kit/` would fail on foreign files, so ours go beside it. */
export function kitFolder(visuals: string, name: string): string {
  let scripts: Record<string, string> = {};
  try { scripts = (JSON.parse(readFileSync(join(visuals, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}; } catch { /* not a node project */ }
  const guarded = join(visuals, 'products', slug(name));
  if (existsSync(join(guarded, 'brand.json'))) return guarded;
  return scripts['brand:check'] ? guarded : join(visuals, 'brand-kit', slug(name));
}

/** The kits made here, for a command that names none. */
const kitsIn = (visuals: string): string[] => ['products', 'brand-kit'].flatMap((d) => {
  const at = join(visuals, d);
  return existsSync(at) ? readdirSync(at).map((k) => join(at, k)).filter((k) => existsSync(join(k, 'brand.json'))) : [];
});

export function visualsRoot(from: string): string {
  const root = findWorkspaceRoot(resolve(from)) ?? resolve(from);
  return loadConfig(workspacePaths(root).config).companions?.visuals ?? guessCompanion(root, 'visuals').path ?? join(root, 'visuals');
}

export async function assetsCommand(from: string, args: string[], out: (t: string) => void): Promise<number> {
  const [action = 'init', ...rest] = args;
  const flag = (name: string) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  const all = (name: string) => rest.flatMap((a, i) => (a === name && rest[i + 1] ? [rest[i + 1]!] : []));
  const visuals = flag('--visuals') ? resolve(from, flag('--visuals')!) : visualsRoot(from);
  const name = flag('--name') ?? basename(findWorkspaceRoot(resolve(from)) ?? resolve(from));
  const usual = flag('--dir') ? resolve(from, flag('--dir')!) : kitFolder(visuals, name);
  // The kit is named after the brand, and the folder often is not: with one kit here, that is the one meant.
  const others = flag('--dir') || flag('--name') || existsSync(join(usual, 'brand.json')) || ['init', 'draft'].includes(action) ? [] : kitsIn(visuals);
  if (others.length > 1) { out(`there are ${others.length} kits here: ${others.map((k) => basename(k)).join(', ')}. Say which: onecrew assets ${action} --name "<name>"`); return 2; }
  const dir = others[0] ?? usual;
  const stored = join(dir, 'brand.json');
  const saved = existsSync(stored) ? (JSON.parse(readFileSync(stored, 'utf8')) as BrandInput) : null;

  if (action === 'check') {
    const problems = checkKit(dir, { images: rest.includes('--images') });
    if (!problems.length) out(`${dir} is complete${rest.includes('--images') ? ', including every image size' : ' (SVG kit; add --images to require the PNG and ICO exports)'}.`);
    for (const p of problems) out(`  ${p.file}: ${p.problem}`);
    const ready = targetsReady(problems);
    out(`targets: ${Object.entries(ready).map(([t, ok]) => `${t} ${ok ? 'ready' : 'not ready'}`).join(', ')}`);
    return problems.length ? 1 : 0;
  }

  if (action === 'draft') {
    if (!flag('--name')) { out('usage: onecrew assets draft --name "<name>" [--color "#hex"] [--symbol <id>]'); return 2; }
    const input = draftFromName(flag('--name')!, { ...(flag('--color') ? { color: flag('--color')! } : {}), ...(flag('--symbol') ? { symbol: flag('--symbol') as SymbolId } : {}) });
    const r = writeKit(dir, input);
    out(`first draft of ${input.name} in ${dir}: ${r.written.length} file(s), colour ${input.color} from the name. It is a draft: set your own line and check it: onecrew assets update --tagline "..." ; onecrew assets check`);
    return 0;
  }

  if (action === 'brief') {
    const brief = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1]!.startsWith('--'))).join(' ');
    const agent = flag('--agent');
    if (!brief || !agent) { out('usage: onecrew assets brief "<what the product is and who it is for>" --agent "<command that reads a prompt on stdin and prints JSON>"'); return 2; }
    const res = spawnSync(agent, { windowsHide: true, shell: true, input: briefPrompt(brief), encoding: 'utf8', timeout: 300000 });
    if (res.status !== 0) { out(`the agent command failed (exit ${res.status ?? 'none'}): ${(res.stderr || '').trim().split('\n')[0] ?? ''}`); return 1; }
    try {
      const r = writeCandidates(dir, brief, res.stdout);
      out(`${r.written.length} candidate(s) in ${join(dir, 'candidates')}, with the prompt stored. Review them; none is used until you promote one.`);
      for (const why of r.refused) out(`  refused ${why}`);
      return r.written.length ? 0 : 1;
    } catch (err) { out((err as Error).message); return 1; }
  }

  if (action === 'concepts') {
    const page = join(dir, 'concepts.html');
    mkdirSync(dir, { recursive: true });
    writeFileSync(page, conceptSheet({ name: flag('--name') ?? saved?.name ?? name, tagline: '', color: flag('--color') ?? saved?.color ?? '#0e7490', points: [] }));
    out(`open ${page}, then choose: onecrew assets update --symbol <${Object.keys(SYMBOLS).join('|')}>`);
    return 0;
  }

  if (action === 'init' || action === 'update') {
    if (action === 'update' && !saved) { out(`no kit at ${dir}. Make one: onecrew assets init --name "<name>"`); return 2; }
    const input: BrandInput = {
      name: flag('--name') ?? saved?.name ?? name,
      tagline: flag('--tagline') ?? saved?.tagline ?? 'Tell people what it does in one line',
      color: flag('--color') ?? saved?.color ?? '#0e7490',
      points: all('--point').length ? all('--point') : saved?.points ?? [],
      ...(flag('--symbol') ?? saved?.symbol ? { symbol: (flag('--symbol') ?? saved?.symbol) as SymbolId } : {}),
    };
    // Flags are the newest word on the input, so the stored copy is replaced when one is given.
    const changedInput = saved && ['--name', '--tagline', '--color', '--point', '--symbol'].some((f) => rest.includes(f));
    if (changedInput) { const { rmSync } = await import('node:fs'); rmSync(stored); }
    const r = writeKit(dir, input);
    out(`brand kit in ${dir}: ${r.written.length} file(s) written${r.kept.length ? `; kept as yours: ${r.kept.join(', ')}` : ''}`);
    out(`  look at it: ${join(dir, 'index.html')}`);
    if (!saved && !flag('--tagline')) out('  set your own line and colour: onecrew assets update --tagline "..." --color "#0e7490"');
    if (!input.symbol) out('  the mark is the initials; see the other symbols: onecrew assets concepts');
    out('  next: onecrew assets export (PNG and ICO)   onecrew assets video');
    return 0;
  }

  if (action === 'export' || action === 'video') {
    if (!saved) { out(`no kit at ${dir}. Make one first: onecrew assets init --name "<name>"`); return 2; }
    const browser = findBrowser();
    if (!browser) { out('Chrome or Edge is needed for PNG, ICO and video. Install one, or set ONECREW_BROWSER to its path. The SVG kit needs neither.'); return 1; }
    if (action === 'export') {
      const files = await exportImages(dir, browser);
      out(`wrote ${files.length} image(s) in ${dir}`);
      return 0;
    }
    if (!saved.points.length) { out('the video shows your points. Add some: onecrew assets update --point "..." --point "..."'); return 2; }
    out('recording, in real time...');
    const v = await renderVideo(saved, join(dir, 'video', `${slug(saved.name)}-intro`), browser, { secondsPerScene: Number(flag('--seconds') ?? 3) || 3 });
    out(`${v.file} (${v.seconds}s, ${Math.round(v.bytes / 1024)} KB, silent)`);
    return 0;
  }

  out('onecrew assets                 what is there\nonecrew assets init --name "..." [--tagline "..."] [--color "#hex"] [--point "..."]...\nonecrew assets concepts        choose the mark by eye, then: assets update --symbol <id>\nonecrew assets draft --name "..."   a first draft from a name alone (the colour comes from the name)\nonecrew assets brief "..." --agent "<command>"   candidates from your agent, prompt stored, none used until you promote one\nonecrew assets check [--images]   required files and sizes present, nothing a placeholder\nonecrew assets update | export | video [--seconds n]      [--visuals <folder>] [--dir <folder>]');
  return 2;
}
