/**
 * `onecrew policy packs|enable|disable|check|explain|waive`: the curated policy packs, free. The bare word lists the packs.
 */
import { topLevel } from '../git/git.ts';
import { check, loadPacks, readConfig, writeConfig } from './policy.ts';

export const POLICY_WORDS = ['packs', 'enable', 'disable', 'check', 'explain', 'waive'];

export interface PolicyIO { out: (t: string) => void; json: boolean; cwd: string }

function rows(cells: string[][]): string {
  const w = cells[0]?.map((_, i) => Math.max(...cells.map((r) => (r[i] ?? '').length))) ?? [];
  return cells.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]!))).join('  ')).join('\n');
}

/** Returns the exit code: 0 passing, 1 a rule failed or the action could not run, 2 usage. */
export function policyCommand(sub: string, args: string[], io: PolicyIO): number {
  const root = topLevel(io.cwd);
  if (!root) { io.out('policy packs check a git repository; run this inside one'); return 1; }
  const flags = args.filter((a) => a.startsWith('--'));
  const pos = args.filter((a) => !a.startsWith('--'));
  const strict = flags.includes('--strict');
  const bad = flags.filter((f) => f !== '--strict' && f !== '--json' && !f.startsWith('--pack'));
  if (bad.length) { io.out(`unknown flag ${bad.join(', ')}`); return 2; }
  try {
    const packs = loadPacks();
    const cfg = readConfig(root);
    if (sub === 'packs') {
      io.out(io.json ? JSON.stringify(packs, null, 2) : [...packs.map((p) => `${cfg.packs.includes(p.id) ? '[on] ' : '[off]'} ${p.id.padEnd(20)} ${p.title}: ${p.summary} (${p.rules.length} rules)`), 'Enable one with: onecrew policy enable <pack>'].join('\n'));
      return 0;
    }
    if (sub === 'enable' || sub === 'disable') {
      const id = pos[0];
      if (!id || !packs.some((p) => p.id === id)) { io.out(`usage: policy ${sub} <${packs.map((p) => p.id).join('|')}>`); return 2; }
      cfg.packs = sub === 'enable' ? [...new Set([...cfg.packs, id])].sort() : cfg.packs.filter((x) => x !== id);
      writeConfig(root, cfg);
      io.out(`${id} ${sub}d. Packs on: ${cfg.packs.join(', ') || 'none'}. Commit .onecrew/policy/config.json.`);
      return 0;
    }
    if (sub === 'check') {
      const named = args.flatMap((a, i) => (a === '--pack' && args[i + 1] ? [args[i + 1]!] : a.startsWith('--pack=') ? [a.slice(7)] : []));
      const wanted = named.length ? named : cfg.packs;
      if (!wanted.length) { io.out('no packs enabled: onecrew policy enable <pack> (see onecrew policy packs), or pass --pack <pack>'); return 1; }
      const unknown = wanted.filter((id) => !packs.some((p) => p.id === id));
      if (unknown.length) { io.out(`no such pack: ${unknown.join(', ')}`); return 2; }
      const chosen = packs.filter((p) => wanted.includes(p.id));
      const r = check(root, chosen, cfg);
      const failing = r.violations.filter((v) => v.severity === 'error' || (strict && v.severity === 'warn'));
      if (io.json) { io.out(JSON.stringify({ ...r, failing: failing.length }, null, 2)); return failing.length ? 1 : 0; }
      const lines: string[] = [];
      if (r.violations.length) lines.push(rows([['severity', 'rule', 'where', 'detail'], ...r.violations.map((v) => [v.severity, `${v.pack}/${v.rule}`, v.file ? `${v.file}${v.line ? `:${v.line}` : ''}` : '-', v.detail])]));
      for (const w of r.waived) lines.push(`waived ${w.pack}/${w.rule}${w.file ? ` (${w.file})` : ''}: ${cfg.waivers[`${w.pack}/${w.rule}`] ?? cfg.waivers[w.rule]}`);
      const rest = r.violations.length - failing.length;
      lines.push(`${r.ran} rules from ${chosen.map((p) => p.id).join(', ')}: ${failing.length ? `${failing.length} failing` : 'passing'}${rest ? `, ${rest} warning${rest === 1 ? '' : 's'} or notes` : ''}. onecrew policy explain <rule> says why and how to fix.`);
      io.out(lines.join('\n'));
      return failing.length ? 1 : 0;
    }
    if (sub === 'explain') {
      const id = pos[0];
      for (const p of packs) for (const r of p.rules) if (id && (r.id === id || `${p.id}/${r.id}` === id)) {
        io.out(io.json ? JSON.stringify({ pack: p.id, ...r }, null, 2) : `${p.id}/${r.id} (${r.severity})\nWhy: ${r.why}\nFix: ${r.fix}`);
        return 0;
      }
      io.out('usage: policy explain <rule id> (policy packs --json lists them)');
      return 2;
    }
    if (sub === 'waive') {
      const [rule, ...why] = pos;
      if (!rule || !why.length) { io.out('usage: policy waive <pack/rule> "<reason>"'); return 2; }
      if (!packs.some((p) => p.rules.some((r) => r.id === rule || `${p.id}/${r.id}` === rule))) { io.out(`no such rule: ${rule}`); return 2; }
      cfg.waivers[rule] = why.join(' ');
      writeConfig(root, cfg);
      io.out(`Waived ${rule}. The reason is shown on every check; review it with .onecrew/policy/config.json.`);
      return 0;
    }
  } catch (e) {
    io.out((e as Error).message);
    return 1;
  }
  io.out(`unknown policy command '${sub}'`);
  return 2;
}
