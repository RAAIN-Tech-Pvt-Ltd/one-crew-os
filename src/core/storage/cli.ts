/** `onecrew storage`: what adapters exist and what each can do, and a checked copy between two of them. */
import { copyStorage, openStorage } from './index.ts';
import { planCommand } from './plan-cli.ts';

export const STORAGE_HELP = `onecrew storage info                              the adapters, and what each can do
onecrew storage migrate --from <spec> --to <spec>   copy every key, then check the counts and values
onecrew storage plan [show]                         where each kind of company information is kept, and whether that works
onecrew storage plan default solo|team [--yes]      the starting choice for one person or a team sharing one installation
onecrew storage plan set <category>=<provider>... [--team] [--yes]   change one or more; refused when a provider cannot meet the need
A spec is files:<folder> (the default kind), sqlite:<file>, postgres:env:<NAME> or mongodb:env:<NAME>. The source is not changed or removed.`;

export function storageCommand(args: string[], out: (t: string) => void, root: string = process.cwd()): number {
  const [sub = 'info'] = args;
  if (sub === 'plan') return planCommand(args.slice(1), root, out);
  if (sub === 'info') {
    out('files    repository files, one JSON file per key; writers are serialized by a lock file; no database');
    out('sqlite   one database file on your machine; atomic transactions; created only when you ask for it');
    out('postgres one table in a PostgreSQL server you run; atomic transactions; needs the pg package; the connection string comes from an environment variable');
    out('mongodb  one collection in a MongoDB server you run; single writes only, no transactions; needs the mongodb package; same for the connection string');
    return 0;
  }
  if (sub === 'migrate') {
    const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
    const from = flag('--from');
    const to = flag('--to');
    if (!from || !to) { out(STORAGE_HELP); return 2; }
    try {
      const src = openStorage(from, '');
      const dst = openStorage(to, '');
      try {
        const r = copyStorage(src, dst);
        for (const [c, n] of Object.entries(r.collections)) out(`${c.padEnd(16)} ${n}`);
        out(`Copied ${r.total} value(s) and checked each. The source was left as it was.`);
      } finally { src.close(); dst.close(); }
      return 0;
    } catch (err) { out((err as Error).message); return 1; }
  }
  out(STORAGE_HELP);
  return 2;
}
