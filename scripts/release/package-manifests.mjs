#!/usr/bin/env node
// Writes the package-manager manifests for a release from its self-contained downloads, with their checksums:
//   node scripts/release/package-manifests.mjs
// Needs build/out/SHA256SUMS with every system's download (build-bundle.mjs --all, then checksums.mjs). Output:
// build/out/channels/onecrewos-cli.rb (Homebrew) and build/out/channels/onecrewos-cli.json (Scoop). Both point at the public
// release page, so neither needs Node.js or an npm account. Nothing is published. winget takes only a program or a
// Windows installer, which there is none of yet; Debian and Ubuntu have the .deb of the release page.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { home: HOME, sentence: SENTENCE, source: SOURCE } = JSON.parse(readFileSync(join(ROOT, 'brand.json'), 'utf8'));
// Homebrew wants a short description with no full stop: the sentence up to its colon.
const SHORT = SENTENCE.split(':')[0];
const API = SOURCE.replace('https://github.com/', 'https://api.github.com/repos/');

/** The address and checksum of one system's download, from the text of SHA256SUMS. */
export function download(sums, version, platform) {
  const name = `onecrewos-cli-${version}-${platform}.tar.gz`;
  const sha256 = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((l) => l[1] === name)?.[0];
  if (!sha256) throw new Error(`SHA256SUMS does not list ${name}: run build-bundle.mjs --all, then checksums.mjs`);
  return { url: `${SOURCE}/releases/download/v${version}/${name}`, sha256 };
}

export function homebrewFormula(version, sums) {
  const cpu = (word, platform) => {
    const d = download(sums, version, platform);
    return `    on_${word} do\n      url "${d.url}"\n      sha256 "${d.sha256}"\n    end`;
  };
  return `class OnecrewosCli < Formula
  desc "${SHORT}"
  homepage "${HOME}"
  version "${version}"
  license "Apache-2.0"

  on_macos do
${cpu('arm', 'darwin-arm64')}
${cpu('intel', 'darwin-x64')}
  end

  on_linux do
${cpu('arm', 'linux-arm64')}
${cpu('intel', 'linux-x64')}
  end

  def install
    libexec.install Dir["*"]
    bin.install_symlink libexec/"bin/onecrew"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/onecrew --version")
  end
end
`;
}

export function scoopManifest(version, sums) {
  const cpu = (platform) => {
    const d = download(sums, version, platform);
    return { url: d.url, hash: d.sha256, extract_dir: `onecrewos-cli-${version}-${platform}` };
  };
  const next = (platform) => ({ url: `${SOURCE}/releases/download/v$version/onecrewos-cli-$version-${platform}.tar.gz`, extract_dir: `onecrewos-cli-$version-${platform}` });
  return `${JSON.stringify({
    version,
    description: SENTENCE,
    homepage: HOME,
    license: 'Apache-2.0',
    architecture: { '64bit': cpu('win-x64'), arm64: cpu('win-arm64') },
    bin: 'bin\\onecrew.cmd',
    // Every version below 1.0.0 is a pre-release, which GitHub's "latest" leaves out.
    checkver: { url: `${API}/releases`, jsonpath: '$[0].tag_name', regex: 'v([\\d.]+)' },
    autoupdate: { architecture: { '64bit': next('win-x64'), arm64: next('win-arm64') }, hash: { url: '$baseurl/SHA256SUMS' } },
  }, null, 2)}\n`;
}

function main() {
  const out = join(ROOT, 'build', 'out');
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const sums = readFileSync(join(out, 'SHA256SUMS'), 'utf8');
  const dir = join(out, 'channels');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'onecrewos-cli.rb'), homebrewFormula(version, sums));
  writeFileSync(join(dir, 'onecrewos-cli.json'), scoopManifest(version, sums));
  console.log(`channel manifests for ${version} written to build/out/channels`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
