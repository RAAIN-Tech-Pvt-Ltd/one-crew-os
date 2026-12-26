#!/usr/bin/env node
// Releases from your own machine, for when GitHub Actions is not available. It does what release.yml does, with your
// own git login and registry credentials. Dry run by default: it verifies, builds and stages, and pushes nothing.
//
//   node scripts/release/release-local.mjs                          dry run: tests, packages, public-repo diff, notes
//   node scripts/release/release-local.mjs --push                   also commit, tag and push the public repository,
//                                                                   publish its release page and tag this repository
//   node scripts/release/release-local.mjs --push --publish npm
//
// Options: --tag vX.Y.Z (default: v + package.json version), --fresh (the first release only: it replaces the public
// history with one commit), --skip-tests, --allow-dirty.
// Credentials come from your environment or a git-ignored .env.release file at the repository root
// (see .env.release.example at the root): npm uses NPM_TOKEN, or your `npm login` without one. The public repository is cloned with your own git credentials.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { notTested, testedCode } from '../../apps/onecrew-website/src/collect-status.mjs';
import { sectionOf } from './prepare.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'build', 'out');
const PUBLIC_DIR = join(ROOT, 'build', 'public-checkout');
const manifest = JSON.parse(readFileSync(join(ROOT, 'scripts', 'release', 'public-manifest.json'), 'utf8'));

const opt = { push: false, publish: [], tag: null, skipTests: false, fresh: false, allowDirty: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--push') opt.push = true;
  else if (a === '--publish') opt.publish = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--tag') opt.tag = argv[++i];
  else if (a === '--fresh') opt.fresh = true;
  else if (a === '--skip-tests') opt.skipTests = true;
  else if (a === '--allow-dirty') opt.allowDirty = true;
  else { console.error(`unknown argument: ${a}`); process.exit(2); }
}
for (const p of opt.publish) if (!['npm'].includes(p)) { console.error(`--publish takes npm; got ${p}`); process.exit(2); }
if (opt.publish.length && !opt.push) { console.error('--publish needs --push, so the public repository always matches the packages'); process.exit(2); }

const envFile = join(ROOT, '.env.release');
if (existsSync(envFile)) process.loadEnvFile(envFile);
// npm reads its registry token from this setting, so the token never appears in an argument or a file of npm's.
if (process.env.NPM_TOKEN) process.env['npm_config_//registry.npmjs.org/:_authToken'] = process.env.NPM_TOKEN;

const run = (cmd, args, cwd = ROOT) => { console.log(`$ ${cmd} ${args.join(' ')}`); const win = process.platform === 'win32';
  const quote = (v) => (win && /\s/.test(v) ? `"${v}"` : v);
  execFileSync(quote(cmd), args.map(quote), { cwd, stdio: 'inherit', shell: win }); };
const out = (cmd, args, cwd = ROOT) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();

const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const tag = opt.tag ?? `v${version}`;

// 1. A release is built from committed code only.
if (!opt.allowDirty && out('git', ['status', '--porcelain'])) { console.error('the working tree has uncommitted changes; commit them or pass --allow-dirty for a dry run'); process.exit(1); }
if (opt.push && opt.allowDirty) { console.error('--push refuses --allow-dirty'); process.exit(1); }
if (opt.push && opt.skipTests) { console.error('--push refuses --skip-tests: only a full pass is published'); process.exit(1); }
// The notes are written before the release, so a missing section fails here rather than after the tests.
const changelog = existsSync(join(ROOT, 'CHANGELOG.md')) ? readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8') : '';
if (!sectionOf(changelog, version)) { console.error(`CHANGELOG.md has no notes for v${version}: run node scripts/release/prepare.mjs <patch|minor|major> --write, read them, and commit`); process.exit(1); }

// 2. Verify.
if (!opt.skipTests) {
  // prepare.mjs ran the typecheck and every test and recorded which code that was. The same code is not tested twice.
  const again = notTested(JSON.parse(readFileSync(join(ROOT, 'apps', 'onecrew-website', 'status.json'), 'utf8')), version, testedCode());
  if (again) { console.log(`Running every test: ${again}.`); run('npm', ['run', 'typecheck']); run('npm', ['test']); }
  else console.log(`Not repeated: the typecheck and every test passed on exactly these files when v${version} was prepared.`);
  run('npm', ['run', 'site:build']);
  run('npm', ['run', 'site:check']);
  run('npm', ['run', 'web:build']);
  // The published copy must pass without anything private beside it.
  const snapshot = join(ROOT, 'build', 'snapshot');
  run(process.execPath, [join(ROOT, 'scripts', 'release', 'sync-public.mjs'), '--target', snapshot]);
  run(process.execPath, [join(ROOT, 'scripts', 'release', 'verify-public.mjs'), snapshot]);
}

// 3. Build every package (checks the tag against the version).
run(process.execPath, [join(ROOT, 'scripts', 'release', 'build-packages.mjs'), '--tag', tag]);
// The downloads that bring their own Node.js: every system's for a release, this one's for a dry run.
run(process.execPath, [join(ROOT, 'scripts', 'release', 'build-bundle.mjs'), ...(opt.push ? ['--all'] : [])]);

// 4. Public repository: clone or update with your own credentials, then sync.
const url = `https://github.com/${manifest.publicRepo}.git`;
if (!existsSync(join(PUBLIC_DIR, '.git'))) run('git', ['clone', url, PUBLIC_DIR]);
const branch = manifest.publicBranch ?? 'main';
run('git', ['fetch', '--tags', 'origin'], PUBLIC_DIR);
// An empty public repository has no branch yet; the first --push creates it.
if (out('git', ['ls-remote', '--heads', 'origin', branch], PUBLIC_DIR)) run('git', ['checkout', '-q', '-B', branch, `origin/${branch}`], PUBLIC_DIR);
run(process.execPath, [join(ROOT, 'scripts', 'release', 'sync-public.mjs'), '--target', PUBLIC_DIR, ...(opt.push ? ['--tag', tag, '--push'] : []), ...(opt.fresh ? ['--fresh'] : [])]);
if (!opt.push) {
  // Leave the checkout as it was, so the next run diffs against the real public state.
  let hasHead = true;
  try { out('git', ['rev-parse', '--verify', '-q', 'HEAD'], PUBLIC_DIR); } catch { hasHead = false; }
  if (hasHead) run('git', ['checkout', '--', '.'], PUBLIC_DIR);
  run('git', ['clean', '-fdq'], PUBLIC_DIR);
}

// 5. The release page on the public repository, its notes and files, and the imported pull requests closed. The tag
// also goes on this repository, so a hotfix can start from exactly what was released.
run(process.execPath, [join(ROOT, 'scripts', 'release', 'checksums.mjs')]);
run(process.execPath, [join(ROOT, 'scripts', 'release', 'publish-release.mjs'), '--tag', tag, ...(opt.push ? ['--push'] : [])]);
if (opt.push) {
  // What the README tells people to fetch must now be there. The release is already out, so a miss is said, not undone.
  try { run(process.execPath, [join(ROOT, 'scripts', 'release', 'check-addresses.mjs'), '--wait']); } catch { process.exitCode = 1; }
  let tagged = true;
  try { out('git', ['rev-parse', '--verify', '-q', `refs/tags/${tag}`]); } catch { tagged = false; }
  if (!tagged) run('git', ['tag', '-a', tag, '-m', `release: ${tag}`]);
  run('git', ['push', 'origin', tag]);
}

// 6. Publish packages, only when asked.
const files = readdirSync(OUT);
const pick = (re) => files.filter((f) => re.test(f)).map((f) => join(OUT, f));
for (const target of opt.publish) {
  if (target === 'npm') for (const f of pick(/^raaintech-onecrewos-cli-.*\.tgz$/)) run('npm', ['publish', f, '--access', 'public', '--provenance=false']); // provenance exists only in CI
}

console.log(opt.push ? `released ${tag}${opt.publish.length ? ` and published to ${opt.publish.join(', ')}` : ''}` : `dry run for ${tag} finished: nothing pushed or published`);
