/** `onecrew search` and `onecrew index`: the same service for the terminal, the browser terminal and agents. */
import { proveActor } from '../company/signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { build, search, status, type Hit } from './index.ts';
import { scopeFor, type Scope } from './scope.ts';

export const SEARCH_HELP = `onecrew search "<question>" [--as <id>] [--limit n] [--json]   the passages that best answer a question, one per file
onecrew index status [--json]    the last indexed commit and every file changed, added or deleted since
onecrew index build [--full]     bring the index up to date; --full deletes it and builds it again from git

search brings the index up to date first, reading again only the files whose content changed. The index is a cache
under the onecrew data folder, never in the repository; deleting it loses nothing. Paths listed in
.onecrew/search.json as { "exclude": ["folder/"] } are never indexed.

search reads this repository and, when it is kept as its own repository, the business companion. Once the workspace
has an employee registry, --as <id> is required: each repository is searched only when that person's teams grant it at
read or above in the org snapshot as it is now. With no registry, results are not limited by who asks.`;

export interface Io { home?: string; now?: Date; api?: GitHubApi }

const fail = (text: string) => ({ lines: [text], code: 1 });

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

interface Found extends Hit { source: string }

function hitLines(hits: Found[], labelled: boolean): string[] {
  return hits.flatMap((h, i) => [
    `${i + 1}. ${labelled ? `${h.source}: ` : ''}${h.path}:${h.line}  ${h.title}`,
    `   ${h.snippet.slice(0, 220)}`,
    `   ${h.commit === 'uncommitted' ? 'not committed yet' : `commit ${h.commit.slice(0, 7)}${h.date ? `, ${h.date.slice(0, 10)}` : ''}`}`,
  ]);
}

/** Runs `search`. Exit 1 when the question is missing or the folder is not a git repository. */
export function searchCommand(args: string[], root: string, io: Io = {}): { lines: string[]; code: number } {
  const json = args.includes('--json');
  const limitText = flagValue(args, '--limit');
  const asText = flagValue(args, '--as');
  const as = asText && !asText.startsWith('--') ? asText : undefined;
  const words = args.filter((a, i) => a !== '--json' && a !== '--limit' && a !== '--as' && args[i - 1] !== '--limit' && args[i - 1] !== '--as');
  const question = words.join(' ').trim();
  if (!question) return fail(`search needs a question: there is nothing to look for. e.g. search "where are services discovered"\n${SEARCH_HELP}`);
  const limit = limitText === undefined ? 5 : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return fail(`--limit ${limitText ?? ''} is not a number from 1 to 50. Try: search "${question}" --limit 10`);
  if (args.includes('--as') && !as) return fail(`--as needs the id of the person asking. Try: search "${question}" --as <your id>`);
  let scope: Scope;
  try { scope = scopeFor(root, proveActor(root, as, io.api ?? ghApi), { home: io.home, now: io.now }); } catch (e) { return fail((e as Error).message); }
  const found: Found[] = [];
  for (const c of scope.corpora) {
    try { build(c.root, { home: io.home }); } catch (e) { return fail(`search could not read ${c.root}: it needs a git repository (${(e as Error).message.split('\n')[0]}). Try: cd into the repository, then search again`); }
    found.push(...search(c.root, question, { home: io.home, limit, ...(c.may ? { may: c.may } : {}) }).map((h) => ({ ...h, source: c.label })));
  }
  // Scores from two indexes are close enough to interleave; within one repository the order is the index's own.
  const hits = found.sort((a, b) => a.score - b.score || a.source.localeCompare(b.source) || a.path.localeCompare(b.path)).slice(0, limit);
  const searched = scope.corpora.map((c) => c.label);
  if (json) return { lines: [JSON.stringify({ question, searched, as: scope.who ?? null, snapshotAt: scope.snapshotAt ?? null, stale: scope.stale ?? false, hits }, null, 2)], code: 0 };
  const note = scopeNote(scope, searched);
  if (!hits.length) return { lines: [`nothing in ${searched.join(' or ')} matches "${question}". Try other words, or a name from the code.`, ...note], code: 0 };
  return { lines: [...hitLines(hits, scope.corpora.length > 1), ...note], code: 0 };
}

/** One line on what was searched and for whom, so a person can see why a result is or is not there. */
function scopeNote(scope: Scope, searched: string[]): string[] {
  if (!scope.who) return scope.corpora.length > 1 ? [`searched ${searched.join(' and ')}; not limited by who asks, because this workspace has no employee registry`] : [];
  const at = scope.snapshotAt ? `the org snapshot imported ${scope.snapshotAt.slice(0, 10)}` : 'no org snapshot';
  return [`searched ${searched.join(' and ')} for ${scope.who}, by team access in ${at}${scope.stale ? `, which is more than 7 days old. Refresh it: onecrew company people import --org <org>` : ''}`];
}

/** Runs `index status` and `index build`. */
export function indexCommand(args: string[], root: string, io: Io = {}): { lines: string[]; code: number } {
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  try {
    if (rest[0] === 'build') {
      if (rest.slice(1).some((a) => a !== '--full')) return fail(`index build takes only --full. Try: index build --full`);
      const r = build(root, { home: io.home, full: rest.includes('--full') });
      if (json) return { lines: [JSON.stringify(r, null, 2)], code: 0 };
      return { lines: [`indexed ${r.indexed} file(s), removed ${r.removed}, in ${r.ms} ms: ${r.files} files and ${r.passages} passages at commit ${r.commit?.slice(0, 7) ?? 'none'}${r.withheld ? `; ${r.withheld} text(s) that look like secrets were withheld` : ''}`], code: 0 };
    }
    if (rest[0] === 'status' || rest.length === 0) {
      const s = status(root, io.home);
      if (json) return { lines: [JSON.stringify(s, null, 2)], code: 0 };
      if (!s.exists) return { lines: [`no index yet for this repository; ${s.added.length} file(s) would be indexed. Try: index build`], code: 0 };
      const stale = [...s.changed.map((p) => `  changed  ${p}`), ...s.added.map((p) => `  added    ${p}`), ...s.removed.map((p) => `  deleted  ${p}`)];
      return {
        lines: [
          `last indexed commit ${s.commit?.slice(0, 7) ?? 'none'} at ${s.builtAt ?? 'unknown'}; HEAD is ${s.head?.slice(0, 7) ?? 'unknown'}. ${s.files} files, ${s.passages} passages.`,
          ...(s.schemaChanged ? ['the index was built by another onecrew version and is rebuilt in full on the next search or index build'] : []),
          stale.length ? `${stale.length} file(s) are stale; search or index build reads them again:` : 'nothing is stale.',
          ...stale,
        ],
        code: 0,
      };
    }
  } catch (e) { return fail(`index could not read ${root}: it needs a git repository (${(e as Error).message.split('\n')[0]}). Try: cd into the repository first`); }
  return fail(`unknown index command '${rest[0]}': index takes status or build. Try: index status\n${SEARCH_HELP}`);
}
