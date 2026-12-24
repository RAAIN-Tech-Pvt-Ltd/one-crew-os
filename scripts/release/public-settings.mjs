#!/usr/bin/env node
// Sets up the public repository the way the release and contribution flow expects it: its description and topics,
// issues on and the wiki off, private vulnerability reporting on, and the labels the issue forms and the import use.
// Dry run by default: it prints what it would set. Safe to run again; it only creates or updates.
//
//   node scripts/release/public-settings.mjs            dry run
//   node scripts/release/public-settings.mjs --apply    set them, with your own gh login (repository admin)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = (...path) => JSON.parse(readFileSync(join(ROOT, ...path), 'utf8'));
const repo = json('scripts', 'release', 'public-manifest.json').publicRepo;
const brand = json('brand.json');

export const SETTINGS = {
  description: brand.sentence,
  homepage: brand.home,
  topics: ['terminal', 'developer-tools', 'coding-agents', 'session-handoff', 'cli', 'nodejs'],
};

/** Every label the issue forms and the contribution flow apply. */
export const LABELS = [
  ['bug', 'd73a4a', 'Something works wrongly'],
  ['feedback', '0e7490', 'From an issue form'],
  ['suggestion', 'a2eeef', 'An idea for something new'],
  ['improvement', '84b6eb', 'A way to make something better'],
  ['capability-feedback', 'c5def5', 'Does this work for you'],
  ['triaged', 'ededed', 'Looked at by the feedback rules'],
  ['possible-duplicate', 'cfd3d7', 'Reads like an earlier issue; a person checks'],
  ['needs-review', 'fbca04', 'Held for a person: it looks like spam or carries a secret'],
  ['good first issue', '7057ff', 'A small, well-described change to start with'],
  ['imported', '0e8a16', 'Imported into the development repository; ships in the next release'],
  ['not-imported', 'e4e669', 'Not imported; the comment says why'],
];

function main() {
  const apply = process.argv.includes('--apply');
  const gh = (...a) => { console.log(`$ gh ${a.join(' ')}`); if (apply) execFileSync('gh', a, { stdio: ['ignore', 'pipe', 'inherit'] }); };
  gh('repo', 'edit', repo, '--description', SETTINGS.description, '--homepage', SETTINGS.homepage, '--enable-issues', '--enable-wiki=false', ...SETTINGS.topics.flatMap((t) => ['--add-topic', t]));
  gh('api', '-X', 'PUT', `repos/${repo}/private-vulnerability-reporting`);
  for (const [name, color, description] of LABELS) gh('label', 'create', name, '-R', repo, '--color', color, '--description', description, '--force');
  console.log(apply ? `set up ${repo}` : 'dry run: nothing changed (add --apply)');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
