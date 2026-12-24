import { join, resolve } from 'node:path';
import type { GitHubApi } from '../roles/github.ts';
import { importHistorical } from './decisions.ts';
import { driveOf, person } from '../drive/cli.ts';
import { addDrive, FOLDERS, publishToDrive } from './drive-assets.ts';
import { assess, publish, readInventory, saveInventory, takeInventory, writeReports, type AssetApi } from './assets.ts';

export const ASSETS_HELP = `onecrew company assets inventory [--repo <owner/name>]... [--as <id>] [--out <dir>]   read the documents and open issues of the named repositories (default: the repository inventory), classify them and write ASSET_INVENTORY.md and MIGRATION_REPORT.md (default docs/implementation); originals are only read; with --as it also reads what that person may open in the company Drive, except people, pay, contract and legal records
onecrew company assets report [--out <dir>]   write the two reports again from the last inventory, with the current migration status
onecrew company assets publish --into <checkout>|drive [--as <id> [--agent]] [--yes]   copy each record ready to publish into <checkout>/<category>/ with a link to its source, and record decisions as historical_unverified when --as is given; without --yes it only lists what would be written; never overwrites and never touches an original. --into drive makes a Google Doc for each record the storage plan keeps in Drive, as the person named by --as
Duplicates and conflicts are reported for a person to settle; nothing is merged, deleted, moved or archived.`;

const flag = (a: string[], n: string): string | undefined => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
const flags = (a: string[], n: string): string[] => a.flatMap((x, i) => (x === `--${n}` && a[i + 1] ? [a[i + 1]!] : []));

export async function assetsCommand(rest: string[], root: string, out: (t: string) => void, api: GitHubApi): Promise<number> {
  const sub = rest[0];
  const reader: AssetApi = { get: (path) => api.call('GET', path) };
  const dir = resolve(root, flag(rest, 'out') ?? join('docs', 'implementation'));
  try {
    if (sub === 'inventory') {
      let inv = takeInventory(root, reader, flags(rest, 'repo'));
      const drive = driveOf(root); const as = flag(rest, 'as');
      if (drive && as) inv = await addDrive(inv, drive, person(root, as));
      else inv.inaccessible.push({ source: 'Google Drive', why: drive ? 'say who is reading with --as <id>: only what they may open is read' : 'no company Drive is set up (onecrew company drive setup)' });
      if (!inv.inspected.length && !flags(rest, 'repo').length) { out('no repositories to read; name them with --repo <owner/name> or run: onecrew company repos discover --org <org>'); return 1; }
      saveInventory(root, inv);
      const { entries, findings } = assess(root, inv);
      const files = writeReports(dir, inv, entries, findings);
      out(`${entries.length} assets from ${inv.inspected.length} sources; ${findings.length} duplicates or conflicts for a person to settle; ${entries.filter((e) => e.publishable).length} ready to publish.`);
      for (const i of inv.inaccessible) out(`not inspected: ${i.source} (${i.why})`);
      out(`Wrote ${files.join(' and ')}. No original was changed.`);
      return 0;
    }
    const inv = readInventory(root);
    if (sub === 'report' || sub === 'publish') if (!inv) { out('no inventory yet; run: onecrew company assets inventory'); return 1; }
    if (sub === 'report') {
      const { entries, findings } = assess(root, inv!);
      out(`Wrote ${writeReports(dir, inv!, entries, findings).join(' and ')}.`);
      return 0;
    }
    if (sub === 'publish') {
      const into = flag(rest, 'into');
      if (!into) { out(ASSETS_HELP); return 2; }
      const toDrive = into === 'drive';
      const as = flag(rest, 'as');
      const drive = toDrive ? driveOf(root) : undefined;
      if (toDrive && !drive) { out('no company Drive is set up: onecrew company drive setup'); return 1; }
      if (toDrive && !as) { out('publishing into the Drive needs --as <id>: the person must be allowed to change the folder'); return 2; }
      const target = toDrive ? 'the company Drive' : resolve(root, into);
      if (!rest.includes('--yes')) {
        const ready = assess(root, inv!).entries.filter((e) => e.publishable && e.status === 'not migrated' && (e.provider === 'drive') === toDrive);
        for (const e of ready) out(`would write ${toDrive ? FOLDERS[e.category!] : join(target, e.category!)}/ from ${e.asset.id} (${e.kind})`);
        out(ready.length ? `${ready.length} records would be written into ${target}. Run again with --yes to write them.` : 'Nothing is ready to publish.');
        return 0;
      }
      const decide = as ? (t: string, source: string): string => importHistorical(root, [{ title: t, source }], { id: as, kind: rest.includes('--agent') ? 'agent' : 'human' })[0]!.id : undefined;
      const r = drive ? await publishToDrive(root, inv!, drive, person(root, as), decide ? { decide } : {}) : publish(root, inv!, target, decide ? { decide } : {});
      const { entries, findings } = assess(root, inv!);
      writeReports(dir, inv!, entries, findings, r.failed);
      out(`${r.written.length} records written into ${target}; ${r.skipped.length} skipped; ${r.failed.length} failed.${toDrive ? '' : ' Commit and push them yourself.'} The reports in ${dir} are updated.`);
      for (const s of r.skipped) out(`skipped ${s.id}: ${s.why}`);
      for (const f of r.failed) out(`failed ${f.id}: ${f.why}`);
      if (!as && entries.some((e) => e.kind.startsWith('decision'))) out('Decisions were written as files only; add --as <id> to also record them in the decision register as historical_unverified.');
      return r.failed.length ? 1 : 0;
    }
  } catch (e) { out((e as Error).message); return 1; }
  out(ASSETS_HELP);
  return 2;
}
