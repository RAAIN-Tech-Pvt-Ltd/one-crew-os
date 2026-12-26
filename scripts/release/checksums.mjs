#!/usr/bin/env node
// Prepares what the install scripts download: the npm package under a name that does not change with the version,
// both install scripts, and SHA256SUMS over everything attached to the release, with the self-contained downloads.
//
//   node scripts/release/checksums.mjs [folder]     default build/out
import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = resolve(process.argv[2] ?? join(ROOT, 'build', 'out'));
const built = readdirSync(out).filter((f) => /^raaintech-onecrewos-cli-\d.*\.tgz$/.test(f));
if (built.length !== 1) {
  console.error(`expected exactly one npm package in ${out}, found ${built.length}: build it first (release:packages)`);
  process.exit(1);
}
copyFileSync(join(out, built[0]), join(out, 'onecrew-cli.tgz'));
for (const script of ['install.ps1', 'install.sh']) copyFileSync(join(ROOT, 'scripts', 'install', script), join(out, script));
// The npm package is attached under its fixed name only, and the channel manifests go to their own repositories.
const files = readdirSync(out, { withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'SHA256SUMS' && e.name !== built[0]).map((e) => e.name).sort();
writeFileSync(join(out, 'SHA256SUMS'), files.map((f) => `${createHash('sha256').update(readFileSync(join(out, f))).digest('hex')}  ${f}\n`).join(''));
console.log(`SHA256SUMS covers ${files.length} file(s)`);
