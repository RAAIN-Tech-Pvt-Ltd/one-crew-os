/** `onecrew storage plan`: show, default and set the provider of each data category. Nothing is written without --yes. */
import { moveRecords, type MoveOptions } from '../company/records.ts';
import { CATEGORIES, DEFAULTS, matrix, planChanges, PROVIDERS, readPlan, savePlan, validate, withoutAdapter, type Choices, type Mode, type Provider, planFile } from './plan.ts';

export function planCommand(args: string[], root: string, out: (t: string) => void, move: MoveOptions = {}): number {
  const yes = args.includes('--yes');
  const team = args.includes('--team');
  const rest = args.filter((a) => !a.startsWith('--'));
  const [sub = 'show', ...more] = rest;
  const saved = readPlan(root);
  const note = (choices: Choices): void => {
    const n = withoutAdapter(choices); if (n.length) out(`Chosen, but not read or written by this program yet: ${n.join(', ')}.`);
    const moved = saved ? planChanges(saved.choices, choices) : [];
    if (moved.length) { out(`Changes from the saved plan (${moved.length}):`); for (const m of moved) out(`  ${m}`); }
  };
  /** Saves the plan after moving the records it changes; nothing is saved when a move cannot be made. */
  const save = (mode: Mode, choices: Choices): number => {
    // With no saved plan, records were kept by the solo default.
    const before = saved?.choices ?? DEFAULTS.solo;
    let report;
    try { report = moveRecords(root, before, choices, { ...move, dryRun: !yes }); } catch (e) { out(`Not saved: ${(e as Error).message}`); return 1; }
    for (const r of report.filter((x) => x.records)) out(`${yes ? 'Moved' : 'Would move'} ${r.records} ${r.kind} record${r.records === 1 ? '' : 's'} from ${PROVIDERS[r.from as Provider]?.label ?? r.from} to ${PROVIDERS[r.to as Provider]?.label ?? r.to}, each checked after copying${yes ? '; the old copy is left as it was' : ''}.`);
    if (!yes) { out('Nothing saved. Add --yes to save this plan.'); return 0; }
    savePlan(root, { version: 1, mode, choices });
    out(`Saved to ${planFile(root)}.`);
    return 0;
  };

  if (sub === 'show') {
    if (!saved) { out('No storage plan saved. Start from a default: onecrew storage plan default solo|team'); for (const l of matrix(DEFAULTS.solo, 'solo')) out(l); return 0; }
    for (const l of matrix(saved.choices, saved.mode)) out(l);
    note(saved.choices);
    return 0;
  }
  if (sub === 'default') {
    const mode = more[0];
    if (mode !== 'solo' && mode !== 'team') { out('usage: onecrew storage plan default solo|team [--yes]'); return 2; }
    const choices = DEFAULTS[mode as Mode];
    for (const l of matrix(choices, mode)) out(l);
    note(choices);
    return save(mode, choices);
  }
  if (sub === 'set') {
    const base = saved ?? { version: 1 as const, mode: 'solo' as Mode, choices: { ...DEFAULTS.solo } };
    const choices: Choices = { ...base.choices };
    const mode: Mode = team ? 'team' : base.mode;
    for (const pair of more) {
      const [cat, prov] = pair.split('=');
      if (!cat || !prov || !CATEGORIES.some((c) => c.id === cat)) { out(`'${pair}' is not <category>=<provider>; categories: ${CATEGORIES.map((c) => c.id).join(', ')}`); return 2; }
      if (!(prov in PROVIDERS)) { out(`'${prov}' is not a provider; providers: ${Object.keys(PROVIDERS).join(', ')}`); return 2; }
      choices[cat] = prov as Provider;
    }
    const bad = validate(choices, mode);
    for (const l of matrix(choices, mode)) out(l);
    if (bad.length) { out(`Not saved: ${bad.length} problem(s).`); return 1; }
    note(choices);
    return save(mode, choices);
  }
  out('usage: onecrew storage plan [show] | default solo|team [--yes] | set <category>=<provider>... [--team] [--yes]');
  return 2;
}
