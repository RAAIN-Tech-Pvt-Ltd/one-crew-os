#!/usr/bin/env node
// Publishes a release on the public repository, after sync-public.mjs has pushed its tag: the release's notes from
// CHANGELOG.md with the commands that install exactly this version, and the files the installers and users fetch
// (the npm package, the self-contained downloads, both install scripts, SHA256SUMS). Then it thanks and closes each public pull request this release
// carries (a "Public-PR: <n>" trailer since the previous tag): their changes reach the public repository only inside
// the release snapshot, so GitHub cannot mark them merged. Each public issue it answers (a "Public-Issue: <n>" trailer)
// is told which release has the change, and closed.
// Dry run by default: it prints the release and the pull requests and changes nothing.
//
//   node scripts/release/publish-release.mjs                    dry run for v<package.json version>
//   node scripts/release/publish-release.mjs --tag vX.Y.Z --push
//
// It uses the gh program: your own login, or GH_TOKEN in the release workflow (a token for the public repository with
// Contents, Issues and Pull requests read and write).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORMS } from './build-bundle.mjs';
import { answered, contributions, sectionOf } from './prepare.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ASSETS = ['onecrew-cli.tgz', 'install.sh', 'install.ps1', 'SHA256SUMS'];

/** The files the release page carries: everything SHA256SUMS lists, and the list. Throws when a file or a system is missing. */
export function releaseFiles(sums, version, platforms = PLATFORMS) {
  const listed = sums.split('\n').filter(Boolean).map((l) => l.split(/\s+/)[1]);
  const want = [...ASSETS.filter((f) => f !== 'SHA256SUMS'), ...platforms.map((p) => `onecrewos-cli-${version}-${p}.tar.gz`)];
  const missing = want.filter((f) => !listed.includes(f));
  if (missing.length) throw new Error(`SHA256SUMS does not list ${missing.join(', ')}: run build-packages.mjs, build-bundle.mjs --all, then checksums.mjs`);
  return [...listed, 'SHA256SUMS'];
}

/** What the release page says: the notes, then how to install this version and check the files. */
export function releaseBody(section, version, repo) {
  const raw = `https://raw.githubusercontent.com/${repo}/v${version}`;
  return [
    section,
    '',
    '### Install this version',
    '',
    'Windows (PowerShell):',
    '',
    '```',
    `$env:ONECREW_VERSION = '${version}'; irm ${raw}/install.ps1 | iex`,
    '```',
    '',
    'macOS and Linux:',
    '',
    '```',
    `curl -fsSL ${raw}/install.sh | ONECREW_VERSION=${version} sh`,
    '```',
    '',
    'Neither Node.js nor git is needed: on a computer without them the same lines install the download that brings its own',
    `Node.js. On Debian and Ubuntu you can also download \`onecrewos-cli_${version}_amd64.deb\` (or \`_arm64.deb\`) below and run`,
    `\`sudo apt install ./onecrewos-cli_${version}_amd64.deb\`.`,
    '',
    `The \`onecrewos-cli\` downloads and Debian packages each hold the official Node.js program as a separate file.`,
    '`onecrew-cli.tgz`, the same as the npm package, holds none and needs Node.js 24.',
    '',
    'Already installed? Run the same line again: it moves your copy to this version. Without `ONECREW_VERSION` the',
    'scripts install the newest release.',
    '',
    `Every attached file is listed in \`SHA256SUMS\`. The full history is in [CHANGELOG.md](https://github.com/${repo}/blob/v${version}/CHANGELOG.md).`,
  ].join('\n');
}

/** A version below 1.0.0 is a pre-release and is marked as one. */
export const stage = (version) => (version.startsWith('0.') ? '--prerelease' : '--latest');

const run = (cmd, args, o = {}) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o }).trim();

function main() {
  const argv = process.argv.slice(2);
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    if (['--tag', '--out'].includes(argv[i])) i++;
    else if (argv[i] !== '--push') { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }
  const push = argv.includes('--push');
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const tag = arg('--tag') ?? `v${version}`;
  if (tag !== `v${version}`) throw new Error(`tag ${tag} does not match package.json version ${version}`);
  const out = arg('--out') ?? join(ROOT, 'build', 'out');
  const repo = JSON.parse(readFileSync(join(ROOT, 'scripts', 'release', 'public-manifest.json'), 'utf8')).publicRepo;

  const changelog = existsSync(join(ROOT, 'CHANGELOG.md')) ? readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8') : '';
  const section = sectionOf(changelog, version);
  if (!section) throw new Error(`CHANGELOG.md has no section for v${version}: run scripts/release/prepare.mjs first`);
  // A dry run may hold this system's download only; what is published has every system's.
  const attached = releaseFiles(existsSync(join(out, 'SHA256SUMS')) ? readFileSync(join(out, 'SHA256SUMS'), 'utf8') : '', version, push ? PLATFORMS : []);
  const missing = attached.filter((f) => !existsSync(join(out, f)));
  if (missing.length) throw new Error(`missing in ${out}: ${missing.join(', ')} (run checksums.mjs again)`);

  // The pull requests this release carries: imported after the previous release tag.
  let tagged = true;
  try { run('git', ['rev-parse', '--verify', '-q', `refs/tags/${tag}`]); } catch { tagged = false; }
  // Before the tag exists here (a dry run), the release is what HEAD holds.
  const end = tagged ? tag : 'HEAD';
  let previous = null;
  try { previous = run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${end}^`]); } catch { previous = null; }
  const range = previous ? `${previous}..${end}` : end;
  const log = run('git', ['log', '--format=%an%x1f%B%x1e', range]);
  const prs = contributions(log);
  const issues = answered(log);

  const body = releaseBody(section, version, repo);
  console.log(`release ${tag} on ${repo}: ${attached.join(', ')}\n\n${body}\n`);
  console.log(prs.length ? `public pull requests to thank and close: ${prs.map((p) => `#${p.pr}`).join(', ')}` : 'no public pull requests in this release');
  console.log(issues.length ? `public issues to answer and close: ${issues.map((n) => `#${n}`).join(', ')}` : 'no public issues answered by this release');
  if (!push) { console.log('dry run: nothing published (add --push)'); return; }

  const dir = mkdtempSync(join(tmpdir(), 'onecrew-release-'));
  try {
    const notes = join(dir, 'notes.md');
    writeFileSync(notes, body);
    const files = attached.map((f) => join(out, f));
    let exists = true;
    try { run('gh', ['release', 'view', tag, '-R', repo, '--json', 'tagName']); } catch { exists = false; }
    if (exists) {
      run('gh', ['release', 'edit', tag, '-R', repo, '--title', `OneCrew OS ${tag}`, '--notes-file', notes]);
      run('gh', ['release', 'upload', tag, '-R', repo, '--clobber', ...files]);
    } else {
      // --verify-tag: the tag must already be there, pushed by sync-public.mjs with the snapshot it names.
      run('gh', ['release', 'create', tag, '-R', repo, '--verify-tag', stage(version), '--title', `OneCrew OS ${tag}`, '--notes-file', notes, ...files]);
    }
    console.log(`${exists ? 'updated' : 'published'} https://github.com/${repo}/releases/tag/${tag}`);
    for (const { pr, by } of prs) {
      const state = JSON.parse(run('gh', ['pr', 'view', String(pr), '-R', repo, '--json', 'state'])).state;
      if (state !== 'OPEN') { console.log(`  #${pr} is ${state.toLowerCase()}; left as it is`); continue; }
      run('gh', ['pr', 'comment', String(pr), '-R', repo, '--body', `Thank you, ${by}. This change is released in [${tag}](https://github.com/${repo}/releases/tag/${tag}), with your authorship and sign-off kept. Changes reach this repository inside each release snapshot, so this pull request is closed rather than merged.`]);
      run('gh', ['pr', 'close', String(pr), '-R', repo]);
      console.log(`  #${pr} thanked and closed`);
    }
    for (const n of issues) {
      const state = JSON.parse(run('gh', ['issue', 'view', String(n), '-R', repo, '--json', 'state'])).state;
      if (state !== 'OPEN') { console.log(`  #${n} is ${state.toLowerCase()}; left as it is`); continue; }
      run('gh', ['issue', 'close', String(n), '-R', repo, '--reason', 'completed', '--comment', `This is in [${tag}](https://github.com/${repo}/releases/tag/${tag}). If it is still not right after you update, say so here and we will open it again.`]);
      console.log(`  #${n} answered and closed`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
