#!/usr/bin/env node
// A self-contained artifact: the compiled engine, the official Node runtime for one system, and a launcher, so a
// machine without Node can run onecrew. The runtime is a separate file inside the artifact: it is bundled, not embedded
// in one executable, and not runtime-free.
//   node scripts/release/build-bundle.mjs [--platform linux-x64] [--node-archive <file>] [--node-version 24.x.y]
// Writes build/out/onecrew-<version>-<platform>.tar.gz and adds its line to build/out/SHA256SUMS. Nothing is published.
// Needs build/engine: run `node scripts/release/build-packages.mjs --only npm` first.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'build', 'out');
export const PLATFORMS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win-x64', 'win-arm64'];

export const LAUNCHER = `#!/bin/sh
# Starts the packaged engine with the runtime beside it. Follows links, so a link on PATH works.
self="$0"
while [ -h "$self" ]; do
  dir=$(cd "$(dirname "$self")" && pwd)
  self=$(readlink "$self")
  case "$self" in /*) ;; *) self="$dir/$self" ;; esac
done
here=$(cd "$(dirname "$self")/.." && pwd)
exec "$here/node/node" "$here/engine/bin/onecrew.js" "$@"
`;

export const WINDOWS_LAUNCHER = `@echo off\r
"%~dp0..\\node\\node.exe" "%~dp0..\\engine\\bin\\onecrew.js" %*\r
`;

// On Windows the system's tar is named in full: another tar on PATH reads "C:" as a remote host.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i];
  return o;
}

/** The official archive for a platform, checked against the checksum list published beside it. */
function nodeArchive(platform, nodeVersion, dir) {
  const name = `node-v${nodeVersion}-${platform}.${platform.startsWith('win-') ? 'zip' : 'tar.xz'}`;
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const file = join(dir, name);
  const get = (url, to) => execFileSync('curl', ['-fsSL', '-o', to, url], { stdio: ['ignore', 'inherit', 'inherit'] });
  get(`${base}/${name}`, file);
  get(`${base}/SHASUMS256.txt`, join(dir, 'SHASUMS256.txt'));
  const want = readFileSync(join(dir, 'SHASUMS256.txt'), 'utf8').split('\n').find((l) => l.endsWith(`  ${name}`))?.split(/\s+/)[0];
  if (!want) throw new Error(`${name} is not in the published checksum list`);
  if (sha256(file) !== want) throw new Error(`${name} does not match its published checksum`);
  return file;
}

export function buildBundle({ platform, nodeArchive: given, nodeVersion = process.versions.node }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`unknown platform '${platform}'; use one of ${PLATFORMS.join(', ')}`);
  const engine = join(ROOT, 'build', 'engine');
  if (!existsSync(join(engine, 'bin', 'onecrew.js'))) throw new Error('build/engine is missing: run node scripts/release/build-packages.mjs --only npm first');
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const work = mkdtempSync(join(tmpdir(), 'onecrew-bundle-'));
  try {
    const archive = given ?? nodeArchive(platform, nodeVersion, work);
    const top = `onecrew-${version}-${platform}`;
    const stage = join(work, 'stage', top);
    mkdirSync(join(stage, 'bin'), { recursive: true });
    mkdirSync(join(stage, 'node'), { recursive: true });
    cpSync(engine, join(stage, 'engine'), { recursive: true });
    const windows = platform.startsWith('win-');
    const launcher = windows ? 'onecrew.cmd' : 'onecrew';
    writeFileSync(join(stage, 'bin', launcher), windows ? WINDOWS_LAUNCHER : LAUNCHER);
    chmodSync(join(stage, 'bin', launcher), 0o755);
    // Only the runtime program and its licence, not npm or the headers.
    const unpack = join(work, 'node');
    mkdirSync(unpack);
    // Only bsdtar (Windows, macOS) reads a zip; elsewhere unzip does.
    const zip = archive.endsWith('.zip');
    if (zip && process.platform === 'linux') {
      execFileSync('unzip', ['-q', archive, '-d', join(work, 'zip')]);
      cpSync(join(work, 'zip', readdirSync(join(work, 'zip'))[0]), unpack, { recursive: true });
    } else execFileSync(TAR, ['-xf', archive, '-C', unpack, '--strip-components=1']);
    const runtime = windows ? 'node.exe' : 'node';
    cpSync(windows ? join(unpack, runtime) : join(unpack, 'bin', runtime), join(stage, 'node', runtime));
    cpSync(join(unpack, 'LICENSE'), join(stage, 'node', 'LICENSE'));
    writeFileSync(join(stage, 'RUNTIME.txt'), `Node.js ${nodeVersion} (${platform}) is bundled as node/${runtime}, a separate file. This is not a runtime-free build.\n`);
    mkdirSync(OUT, { recursive: true });
    const file = join(OUT, `${top}.tar.gz`);
    execFileSync(TAR, ['-czf', file, '-C', join(work, 'stage'), top]);
    const sums = join(OUT, 'SHA256SUMS');
    const kept = existsSync(sums) ? readFileSync(sums, 'utf8').split('\n').filter((l) => l && !l.endsWith(`  ${top}.tar.gz`)) : [];
    writeFileSync(sums, `${[...kept, `${sha256(file)}  ${top}.tar.gz`].join('\n')}\n`);
    return { file, version, platform };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = args(process.argv.slice(2));
  const platform = o.platform ?? `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
  const r = buildBundle({ platform, nodeArchive: o['node-archive'], ...(o['node-version'] ? { nodeVersion: o['node-version'] } : {}) });
  console.log(`built ${r.file.replace(`${ROOT}/`, '')} (Node bundled as a separate file)`);
}
