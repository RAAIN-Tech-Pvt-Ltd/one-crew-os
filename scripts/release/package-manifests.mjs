#!/usr/bin/env node
// Writes the package-manager manifests for a release from the built npm tarball, with its checksum:
//   node scripts/release/package-manifests.mjs [--tarball build/out/raaintech-onecrewos-cli-<version>.tgz]
// Output: build/out/channels/onecrew.rb (Homebrew) and build/out/channels/onecrew.json (Scoop). Nothing is published.
// winget and apt need the self-contained installer (issue 15) and are not generated.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { home: HOME, sentence: SENTENCE } = JSON.parse(readFileSync(join(ROOT, 'brand.json'), 'utf8'));
// Homebrew wants a short description with no full stop: the sentence up to its colon.
const SHORT = SENTENCE.split(':')[0];
const registryUrl = (version) => `https://registry.npmjs.org/@raaintech/onecrewos-cli/-/onecrewos-cli-${version}.tgz`;

export function homebrewFormula({ version, sha256 }) {
  return `class Onecrew < Formula
  desc "${SHORT}"
  homepage "${HOME}"
  url "${registryUrl(version)}"
  sha256 "${sha256}"
  license "Apache-2.0"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_match(/\\d{4}\\.\\d+\\.\\d+/, shell_output("#{bin}/onecrew --version"))
  end
end
`;
}

export function scoopManifest({ version, sha256 }) {
  return `${JSON.stringify({
    version,
    description: SENTENCE,
    homepage: HOME,
    license: 'Apache-2.0',
    depends: 'nodejs',
    url: registryUrl(version),
    hash: sha256,
    extract_dir: 'package',
    bin: 'bin\\onecrew.js',
    checkver: { url: 'https://registry.npmjs.org/@raaintech/onecrewos-cli/latest', jsonpath: '$.version' },
    autoupdate: { url: 'https://registry.npmjs.org/@raaintech/onecrewos-cli/-/onecrewos-cli-$version.tgz' },
  }, null, 2)}\n`;
}

export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

function main() {
  const i = process.argv.indexOf('--tarball');
  const out = join(ROOT, 'build', 'out');
  const tarball = i > 0 ? resolve(process.argv[i + 1]) : join(out, readdirSync(out).find((f) => f.endsWith('.tgz')) ?? '');
  const version = /-(\d+\.\d+\.\d+(?:-[\w.]+)?)\.tgz$/.exec(tarball)?.[1];
  if (!version) throw new Error(`cannot read the version from ${tarball}; build the package first (npm run release:packages)`);
  const sha256 = sha256Of(readFileSync(tarball));
  const dir = join(out, 'channels');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'onecrew.rb'), homebrewFormula({ version, sha256 }));
  writeFileSync(join(dir, 'onecrew.json'), scoopManifest({ version, sha256 }));
  console.log(`channel manifests for ${version} (sha256 ${sha256}) written to build/out/channels`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
