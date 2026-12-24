// Brings a contribution from the public repository into a local branch of the private repository, with the author and
// sign-off kept, after the contribution passes the import checks. It never merges into dev by itself: it prints the
// merge command, whose "Public-PR: <n>" trailer is how the release credits the author and closes the pull request.
//   node scripts/release/import-public-pr.mjs --pr 12            (fetches refs/pull/12/head from the public repository)
//   node scripts/release/import-public-pr.mjs --remote <url|path> --ref <ref> [--allow-protected] [--skip-checks]
// It needs a checkout with nothing uncommitted, and leaves you on the branch you started from.
// With --pr, the pull request is labelled and told the outcome (imported, or why not) with your own gh login;
// --quiet leaves it untouched.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkContribution } from '../../src/core/contribution.ts';

const arg = (name) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const has = (name) => process.argv.includes(name);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const manifest = JSON.parse(readFileSync(new URL('./public-manifest.json', import.meta.url), 'utf8'));
const pr = arg('--pr');
const remote = arg('--remote') ?? `https://github.com/${manifest.publicRepo}.git`;
const ref = arg('--ref') ?? (pr ? `refs/pull/${pr}/head` : undefined);
if (!ref) { console.error('give --pr <number> or --ref <ref>'); process.exit(2); }
const branch = `contrib/${(pr ?? ref).replace(/[^\w.-]+/g, '-')}`;

const cur = git('rev-parse', '--abbrev-ref', 'HEAD');
if (git('status', '--porcelain', '--untracked-files=no')) { console.error('commit or stash your changes first: the import works on a branch of this checkout'); process.exit(2); }

// The public repository holds release snapshots, so its history is its own: what a contribution changed is measured from
// the public branch, and each commit is made again here, on top of this branch.
git('fetch', '--quiet', remote, `+${ref}:refs/import/head`, `+refs/heads/${manifest.publicBranch ?? 'main'}:refs/import/base`);
const base = git('merge-base', 'refs/import/base', 'refs/import/head');
const log = git('log', '--reverse', '--no-merges', '--format=%H%x1f%an <%ae>%x1f%aI%x1f%B%x1e', `${base}..refs/import/head`);
const commits = log.split('\x1e').map((c) => c.trim()).filter(Boolean).map((c) => { const [sha, author, date, message] = c.split('\x1f'); return { sha, author, date, message }; });
/** The public path a file has here: some are published from another place. */
const here = new Map(Object.entries(manifest.map ?? {}).map(([from, to]) => [to, from]));
const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-renames'];
const publicFiles = git(...DIFF, '--name-only', '-z', `${base}..refs/import/head`).split('\0').filter(Boolean);
const files = publicFiles.map((f) => here.get(f) ?? f);
const pkg = publicFiles.includes('package.json') && /^\+\s+"dependencies"/m.test(git('diff', `${base}..refs/import/head`, '--', 'package.json'));

const { problems, protectedTouched } = checkContribution(commits, files, manifest, pkg);
for (const line of git('diff', '--raw', '--no-renames', `${base}..refs/import/head`).split('\n')) if (/^:\d+ (120000|160000)/.test(line)) problems.push(`${line.split('\t').pop()}: a link or a submodule, not a file`);
if (protectedTouched.length && !has('--allow-protected')) problems.push(`touches protected paths (${protectedTouched.join(', ')}); an owner must pass --allow-protected after reading the change`);
// Tells the public pull request what happened, so its author is not left waiting on a silent repository.
const tell = (label, body) => {
  if (!pr || has('--quiet')) return;
  try {
    execFileSync('gh', ['pr', 'edit', pr, '-R', manifest.publicRepo, '--add-label', label], { stdio: 'ignore' });
    execFileSync('gh', ['pr', 'comment', pr, '-R', manifest.publicRepo, '--body', body], { stdio: 'ignore' });
  } catch (err) { console.error(`could not label or comment on #${pr} (${err.message.split('\n')[0]}); tell the author yourself`); }
};
if (problems.length) {
  console.error(`not imported:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  // A protected path waits for the owner's decision; only what the author can fix is reported to them.
  const theirs = problems.filter((p) => !/protected paths/.test(p));
  if (theirs.length) tell('not-imported', `Thank you for this. It cannot be imported yet:\n\n${theirs.map((p) => `- ${p}`).join('\n')}\n\nPush a fix to this pull request and it will be checked again. See CONTRIBUTING.md.`);
  process.exit(1);
}

/** One commit's change, with each file at the path it has here. */
function change(sha) {
  const one = (...paths) => execFileSync('git', [...DIFF, '--binary', '--full-index', `${sha}^`, sha, '--', ...paths], { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 });
  const touched = git(...DIFF, '--name-only', '-z', `${sha}^`, sha).split('\0').filter(Boolean);
  const same = touched.filter((f) => !here.has(f));
  const moved = touched.filter((f) => here.has(f)).map((f) => {
    // Only the header names files; every line of the change itself starts with a space, a plus, a minus or an @.
    const text = one(f);
    const end = text.search(/^(@@|GIT binary patch)/m);
    const head = end < 0 ? text : text.slice(0, end);
    return head.replaceAll(`a/${f}`, `a/${here.get(f)}`).replaceAll(`b/${f}`, `b/${here.get(f)}`) + (end < 0 ? '' : text.slice(end));
  });
  return (same.length ? one(...same) : '') + moved.join('');
}

git('checkout', '--quiet', '-B', branch);
try {
  for (const c of commits) {
    const patch = change(c.sha);
    if (!patch) continue;
    execFileSync('git', ['apply', '--index', '--3way', '--whitespace=nowarn', '-'], { input: Buffer.from(patch, 'latin1'), stdio: ['pipe', 'pipe', 'pipe'] });
    execFileSync('git', ['commit', '--quiet', '--no-verify', '--cleanup=verbatim', `--author=${c.author}`, `--date=${c.date}`, '-F', '-'], { input: `${c.message}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
  }
} catch (err) {
  // The checkout was clean before, so what is left over is only this import's.
  git('checkout', '--quiet', '--force', cur);
  git('branch', '-D', branch);
  const why = String(err.stderr ?? err.message).trim().split('\n').slice(0, 5).join('\n');
  console.error(`not imported: it no longer applies to ${cur}\n${why}`);
  tell('not-imported', 'Thank you for this. The code it changes has moved on since the last release, so it no longer applies. We will bring it over by hand, or ask you to update it after the next release.');
  process.exit(1);
}
console.log(`imported ${commits.length} commit(s) as ${branch}; authors kept: ${[...new Set(commits.map((c) => c.author))].join(', ')}`);
if (has('--skip-checks')) { git('checkout', '--quiet', cur); console.log('checks skipped; run npm run check on the branch before merging'); process.exit(0); }
console.log('running the full private checks on the branch...');
const res = spawnSync('npm', ['run', 'check'], { stdio: 'inherit', shell: process.platform === 'win32' });
git('checkout', '--quiet', cur);
if (res.status !== 0) { console.error(`the checks failed on ${branch}; nothing was merged`); process.exit(1); }
tell('imported', 'Thank you. This is imported into the development repository with your authorship and sign-off kept, and the full test suite passed on it. It ships in the next release; this pull request is closed then, with a link to it.');
console.log(`checks passed. To ship it: git merge --no-ff ${branch} -m "Import public pull request ${pr ? `#${pr}` : ref}"${pr ? ` -m "Public-PR: ${pr}"` : ''}`);
if (pr) console.log('The Public-PR trailer credits the authors in the release notes, and the release closes the pull request.');
