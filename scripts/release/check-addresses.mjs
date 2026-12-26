#!/usr/bin/env node
// After a release: asks for every address the public README tells people to install from or download, and exits 1 when
// one does not answer 200, or serves an install script that is not this one. The README is filled for the version in
// package.json, exactly as the snapshot publishes it.
//
//   node scripts/release/check-addresses.mjs           ask once
//   node scripts/release/check-addresses.mjs --wait    ask again for up to two minutes: GitHub needs a moment after a push
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { published } from './sync-public.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The addresses in a README that fetch something from the public repository: raw files, release pages and downloads. */
export function installAddresses(readme, repo) {
  const found = readme.match(/https:\/\/[^\s)`'"|<>]+/g) ?? [];
  return [...new Set(found.filter((u) => u.startsWith(`https://raw.githubusercontent.com/${repo}/`) || u.startsWith(`https://github.com/${repo}/releases/`)))];
}

/** The addresses that do not answer 200, each with what it answered. */
export async function missing(addresses, get = fetch) {
  const bad = [];
  for (const url of addresses) {
    const status = await get(url, { method: 'HEAD', redirect: 'follow' }).then((r) => r.status, (err) => err.message);
    if (status !== 200) bad.push({ url, status });
  }
  return bad;
}

const scriptOf = (url) => /\/(install\.(?:sh|ps1))$/.exec(url)?.[1];
const lf = (text) => text.replaceAll('\r\n', '\n');

/** The addresses that serve an install script other than the one released from here: an old copy still answers 200. */
export async function outdated(addresses, script, get = fetch) {
  const bad = [];
  for (const url of addresses.filter(scriptOf)) {
    const text = await get(url).then((r) => (r.ok ? r.text() : ''), () => '');
    if (lf(text) !== lf(script(scriptOf(url)))) bad.push({ url, status: 'not the released script' });
  }
  return bad;
}

async function main() {
  const { publicRepo } = JSON.parse(readFileSync(join(ROOT, 'scripts', 'release', 'public-manifest.json'), 'utf8'));
  const addresses = installAddresses(published('README.md', 'packaging/public/README.md').toString('utf8'), publicRepo);
  const script = (name) => readFileSync(join(ROOT, 'scripts', 'install', name), 'utf8');
  const ask = async (urls) => {
    const gone = await missing(urls);
    return [...gone, ...await outdated(urls.filter((u) => !gone.some((b) => b.url === u)), script)];
  };
  let bad = await ask(addresses);
  for (let tries = 0; bad.length && process.argv.includes('--wait') && tries < 12; tries++) {
    await new Promise((r) => setTimeout(r, 10_000));
    bad = await ask(bad.map((b) => b.url));
  }
  for (const { url, status } of bad) console.error(`${status}  ${url}`);
  console.log(bad.length ? `${bad.length} of ${addresses.length} address(es) in the public README do not answer as released.` : `all ${addresses.length} addresses in the public README answer, and serve the released install scripts.`);
  if (bad.length) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
