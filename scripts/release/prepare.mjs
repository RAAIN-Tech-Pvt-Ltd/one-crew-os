#!/usr/bin/env node
// Prepares one release: the next version in every place it is kept, and its notes at the top of CHANGELOG.md. The
// notes come from the change records (.changes/) added since the last release tag, grouped by their Release line,
// and credit every public pull request imported since then (a merge commit with a "Public-PR: <n>" trailer). The first
// release has no version before it, so its notes say what the product does.
// Dry run by default: it prints the version and the notes and writes nothing.
//
//   node scripts/release/prepare.mjs patch|minor|major|X.Y.Z            dry run
//   node scripts/release/prepare.mjs minor --write                      write the version, CHANGELOG.md and the guides'
//                                                                       "tested with" lines, then run the tests and
//                                                                       record them on the site's status page
//
// Then: review CHANGELOG.md, commit "release: vX.Y.Z" and run scripts/release/release-local.mjs (or publish a
// GitHub release on this repository for the release workflow). A change record says "Release: none" to stay out of
// the notes; the notes are public, so they say what a user sees and never name a private path.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The groups of the notes, in the order a reader needs them. */
export const GROUPS = [
  ['breaking', 'Breaking changes'],
  ['security', 'Security'],
  ['added', 'Added'],
  ['changed', 'Changed'],
  ['fixed', 'Fixed'],
  ['removed', 'Removed'],
];

export function bump(current, part) {
  if (/^\d+\.\d+\.\d+$/.test(part)) return part;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!m) throw new Error(`the current version ${current} is not X.Y.Z`);
  const [ma, mi, pa] = m.slice(1).map(Number);
  if (part === 'major') return `${ma + 1}.0.0`;
  if (part === 'minor') return `${ma}.${mi + 1}.0`;
  if (part === 'patch') return `${ma}.${mi}.${pa + 1}`;
  throw new Error(`give patch, minor, major or a version X.Y.Z (got ${part})`);
}

/** The places that hold the version, as [file, the text before the change, after]. Throws if one is not where it should be. */
export function versionEdits(read, from, to) {
  const edits = [];
  const swap = (file, pattern, replace) => {
    const text = read(file);
    if (!pattern.test(text)) throw new Error(`${file} does not hold version ${from} where expected`);
    edits.push([file, text, text.replace(pattern, replace)]);
  };
  const esc = from.replace(/\./g, '\\.');
  swap('package.json', new RegExp(`("version":\\s*")${esc}(")`), `$1${to}$2`);
  // The lock file names the version twice: at its top and for the root package.
  swap('package-lock.json', new RegExp(`^(\\{\\s*"name":\\s*"[^"]+",\\s*"version":\\s*")${esc}(")([\\s\\S]*?"packages":\\s*\\{\\s*"":\\s*\\{\\s*"name":\\s*"[^"]+",\\s*"version":\\s*")${esc}(")`), `$1${to}$2$3${to}$4`);
  swap('src/core/daemon/supervisor.ts', new RegExp(`(export const VERSION = ')${esc}(')`), `$1${to}$2`);
  return edits;
}

/** A change record's title and the release groups it belongs to; null for the template or a record kept out. */
export function parseChange(text) {
  const title = /^# (?:\d{4}-\d{2}-\d{2}: )?(.+)$/m.exec(text)?.[1]?.trim();
  const line = /^- \*\*Release:\*\*\s*(.+)$/m.exec(text)?.[1] ?? '';
  const kinds = [...new Set(line.toLowerCase().split(/[|,]/).map((k) => k.trim()).filter(Boolean))];
  if (!title || !kinds.length || kinds.includes('none')) return null;
  const known = kinds.filter((k) => GROUPS.some(([g]) => g === k));
  // A change left out without a word is a change nobody hears about.
  if (known.length !== kinds.length) throw new Error(`'${title}' says Release: ${line.trim()}. Use one of: ${GROUPS.map(([g]) => g).join(', ')}, none`);
  // A record names its main kind first; "breaking" always shows as breaking.
  return { title, kind: known.includes('breaking') ? 'breaking' : known[0] };
}

/** Public pull requests imported since the last release, from merge commits' "Public-PR: <n>" trailers. */
export function contributions(log) {
  const out = [];
  for (const entry of log.split('\x1e').map((e) => e.trim()).filter(Boolean)) {
    const [author, body] = entry.split('\x1f');
    for (const m of body.matchAll(/^Public-PR:\s*#?(\d+)\s*(?:by\s+(.+))?$/gm)) out.push({ pr: Number(m[1]), by: (m[2] ?? author).trim() });
  }
  return out.filter((c, i) => out.findIndex((d) => d.pr === c.pr) === i);
}

/** The public issues a release answers, from commits' "Public-Issue: <n>" trailers. */
export function answered(log) {
  return [...new Set([...log.replaceAll('\x1e', '\n').matchAll(/^Public-Issue:\s*#?(\d+)\s*$/gm)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

/** The notes of one release, as a CHANGELOG section. */
export function notes(version, date, changes, contributed, repo) {
  const lines = [`## v${version} (${date})`, ''];
  for (const [kind, heading] of GROUPS) {
    const items = changes.filter((c) => c.kind === kind);
    if (!items.length) continue;
    lines.push(`### ${heading}`, '', ...items.map((c) => `- ${c.title}`), '');
  }
  if (contributed.length) lines.push('### Contributors', '', ...contributed.map((c) => `- [#${c.pr}](https://github.com/${repo}/pull/${c.pr}) by ${c.by}`), '');
  if (lines.length === 2) lines.push('Maintenance only: no change a user sees.', '');
  return lines.join('\n');
}

/** True until a release has a section: nobody has a version yet, so there is nothing a change could be measured from. */
export const isFirst = (changelog) => !/^## v/m.test(changelog ?? '');

/** True while one release is all there is: the only time the public history may be started again. */
export const isOnlyRelease = (changelog) => (changelog.match(/^## v/gm) ?? []).length === 1;

/** The notes of the first release: what the product does. What changed on the way there is nobody's news. */
export function firstNotes(version, date, capabilities) {
  return [`## v${version} (${date})`, '', 'The first public version, a pre-release: expect changes between versions.', '',
    '### What it does', '', ...capabilities.map(([area, what]) => `- **${area}:** ${what}`), ''].join('\n');
}

const HEAD = '# Changelog\n\nEvery release of OneCrew OS, newest first. Install a given version with the commands in the README.\n';

/** CHANGELOG.md with a release's section added at the top. Refuses a version that is already there. */
export function withRelease(changelog, section, version) {
  const text = isFirst(changelog) ? HEAD : changelog;
  if (new RegExp(`^## v${version.replace(/\./g, '\\.')} `, 'm').test(text)) throw new Error(`CHANGELOG.md already has v${version}`);
  const at = text.search(/^## v/m);
  return at < 0 ? `${text.trimEnd()}\n\n${section}` : `${text.slice(0, at)}${section}\n${text.slice(at)}`;
}

/** One release's section, read back from CHANGELOG.md: what the release on GitHub says. */
export function sectionOf(changelog, version) {
  const start = changelog.search(new RegExp(`^## v${version.replace(/\./g, '\\.')} `, 'm'));
  if (start < 0) return null;
  const rest = changelog.slice(start);
  const next = rest.slice(3).search(/^## v/m);
  return (next < 0 ? rest : rest.slice(0, next + 3)).trim().split('\n').slice(1).join('\n').trim();
}

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();

/** The last release tag reachable from HEAD, or null before the first release. */
export function lastTag() {
  // git describe fails when there is no tag at all; that is the first release, not an error.
  try { return execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

async function main() {
  const argv = process.argv.slice(2);
  const part = argv.find((a) => !a.startsWith('--'));
  if (!part || argv.includes('--help')) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).join('\n')); process.exit(part ? 0 : 2); }
  const write = argv.includes('--write');
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const current = JSON.parse(read('package.json')).version;
  const since = lastTag();
  // Before the first release, the version in package.json is the one to release.
  const next = isFirst(existsSync(join(ROOT, 'CHANGELOG.md')) ? read('CHANGELOG.md') : '') && !/^\d+\.\d+\.\d+$/.test(part) ? current : bump(current, part);
  const repo = JSON.parse(read('scripts/release/public-manifest.json')).publicRepo;
  const added = git('log', '--diff-filter=A', '--name-only', '--format=', ...(since ? [`${since}..HEAD`] : []), '--', '.changes/')
    .split('\n').filter((f) => /^\.changes\/\d.*\.md$/.test(f) && existsSync(join(ROOT, f))).sort();
  const changes = added.map((f) => parseChange(read(f))).filter(Boolean);
  const contributed = contributions(git('log', '--format=%an%x1f%B%x1e', ...(since ? [`${since}..HEAD`] : [])));
  const date = new Date().toISOString().slice(0, 10);
  const changelog = existsSync(join(ROOT, 'CHANGELOG.md')) ? read('CHANGELOG.md') : '';
  const first = isFirst(changelog);
  const section = first ? firstNotes(next, date, JSON.parse(read('apps/onecrew-website/content/free-capabilities.json'))) : notes(next, date, changes, contributed, repo);
  const updated = withRelease(changelog, section, next);
  console.log(`v${current} -> v${next}${first ? ' (first release): what the product does' : `${since ? ` (since ${since})` : ''}: ${changes.length} change record(s), ${contributed.length} public pull request(s)`}\n`);
  console.log(section);
  if (!write) { console.log('dry run: nothing written (add --write)'); return; }
  if (next !== current) for (const [file, , after] of versionEdits(read, current, next)) writeFileSync(join(ROOT, file), after);
  writeFileSync(join(ROOT, 'CHANGELOG.md'), updated);
  console.log(`wrote v${next} to package.json, package-lock.json, src/core/daemon/supervisor.ts and CHANGELOG.md.`);
  // The tests below follow every guide on this computer, so each says it was tested with this version, here and today.
  const { testedNow } = await import('../../apps/onecrew-website/src/guides.mjs');
  const docs = join(ROOT, 'apps', 'onecrew-website', 'content', 'docs');
  const os = { win32: 'Windows', darwin: 'macOS' }[process.platform] ?? 'Linux';
  for (const f of readdirSync(docs).filter((n) => n.startsWith('guide-'))) writeFileSync(join(docs, f), testedNow(readFileSync(join(docs, f), 'utf8'), { version: next, date, os }));
  // Without the network the page keeps the counts it has, with their date.
  try { execFileSync('npm', ['run', 'site:feedback', '--', '--file'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }); } catch { console.error('The public capability reports were not read, so the capabilities page keeps its last counts. To try again: npm run site:feedback'); }
  // The status page names the version, commit and test counts of what is released, so they are recorded now, not typed.
  for (const script of ['site:status', 'site:build']) execFileSync('npm', ['run', script], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  console.log(`next: read CHANGELOG.md, then  git commit -am "release: v${next}"  and  node scripts/release/release-local.mjs`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
