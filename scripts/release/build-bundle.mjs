#!/usr/bin/env node
// A self-contained artifact: the compiled engine, the official Node runtime for one system, and a launcher, so a
// machine without Node can run onecrew. The runtime is a separate file inside the artifact: it is bundled, not embedded
// in one executable, and not runtime-free.
//   node scripts/release/build-bundle.mjs [--platform linux-x64 | --all] [--node-archive <file>] [--node-version 24.x.y]
// Writes build/out/onecrewos-cli-<version>-<platform>.tar.gz, and for Linux also a Debian package with the same content,
// onecrewos-cli_<version>_<cpu>.deb. checksums.mjs lists them afterwards. Nothing is published. Any system builds all of them.
// Needs build/engine: run `node scripts/release/build-packages.mjs --only npm` first. A downloaded Node is kept in build/node.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ar, tarGz } from './archive.mjs';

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
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--all') o.all = true; else if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i];
  return o;
}

/** The official archive for a platform, checked against the checksum list published beside it. */
function nodeArchive(platform, nodeVersion) {
  // The .tar.gz and not the smaller .tar.xz, which the tar of Windows cannot always read.
  const name = `node-v${nodeVersion}-${platform}.${platform.startsWith('win-') ? 'zip' : 'tar.gz'}`;
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const dir = join(ROOT, 'build', 'node');
  const file = join(dir, name), sums = join(dir, `SHASUMS256-${nodeVersion}.txt`);
  mkdirSync(dir, { recursive: true });
  // A dropped connection carries on from where it stopped; the checksum below is what decides.
  const get = (url, to) => { execFileSync('curl', ['-fsSL', '--retry', '5', '--retry-all-errors', '-C', '-', '-o', `${to}.part`, url], { stdio: ['ignore', 'inherit', 'inherit'] }); renameSync(`${to}.part`, to); };
  if (!existsSync(sums)) get(`${base}/SHASUMS256.txt`, sums);
  const want = readFileSync(sums, 'utf8').split('\n').find((l) => l.endsWith(`  ${name}`))?.split(/\s+/)[0];
  if (!want) throw new Error(`${name} is not in the published checksum list`);
  if (!existsSync(file) || sha256(file) !== want) get(`${base}/${name}`, file);
  if (sha256(file) !== want) throw new Error(`${name} does not match its published checksum`);
  return file;
}

/** The runtime program and its licence out of a Node archive; not npm or the headers. */
function runtimeOf(archive, windows) {
  const work = mkdtempSync(join(tmpdir(), 'onecrew-bundle-'));
  try {
    cpSync(archive, join(work, 'archive'));
    // Only bsdtar (Windows, macOS) reads a zip; elsewhere unzip does.
    if (windows && process.platform === 'linux') execFileSync('unzip', ['-q', 'archive', '*/node.exe', '*/LICENSE'], { cwd: work });
    else execFileSync(TAR, ['-xf', 'archive'], { cwd: work });
    const top = join(work, readdirSync(work).find((n) => n !== 'archive'));
    return { program: readFileSync(windows ? join(top, 'node.exe') : join(top, 'bin', 'node')), licence: readFileSync(join(top, 'LICENSE')) };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/** Every file under a folder, as archive entries below `under`. */
function filesOf(dir, under) {
  return readdirSync(dir, { recursive: true }).map(String).sort().filter((f) => statSync(join(dir, f)).isFile())
    .map((f) => ({ path: `${under}/${f.replaceAll('\\', '/')}`, data: readFileSync(join(dir, f)) }));
}

/** A Debian package of the same content: /usr/lib/onecrew and the command in /usr/bin. It needs nothing else installed. */
export function debPackage({ version, cpu, entries, brand: { sentence, home, company } }) {
  const data = [];
  const made = new Set();
  const folder = (path) => { if (!path || made.has(path)) return; folder(path.split('/').slice(0, -1).join('/')); made.add(path); data.push({ path: `./${path}`, dir: true }); };
  const add = (e, path) => { folder(path.split('/').slice(0, -1).join('/')); data.push({ ...e, path: `./${path}` }); };
  for (const e of entries) add(e, `usr/lib/onecrew/${e.path}`);
  add({ link: '../lib/onecrew/bin/onecrew' }, 'usr/bin/onecrew');
  const size = Math.ceil(entries.reduce((n, e) => n + Buffer.byteLength(e.data), 0) / 1024);
  const control = [
    'Package: onecrewos-cli', `Version: ${version}`, `Architecture: ${cpu === 'x64' ? 'amd64' : cpu}`, `Installed-Size: ${size}`,
    `Maintainer: ${company}`, `Homepage: ${home}`, 'Section: devel', 'Priority: optional', 'Recommends: git',
    // 0.1.1 was packaged as onecrew: this one takes its place.
    'Provides: onecrew', 'Conflicts: onecrew', 'Replaces: onecrew',
    `Description: ${sentence.split(':')[0]}`, ` ${sentence}`, ' Its Node.js runtime is included.', '',
  ].join('\n');
  return ar([['debian-binary', Buffer.from('2.0\n')], ['control.tar.gz', tarGz([{ path: './', dir: true }, { path: './control', data: control }])], ['data.tar.gz', tarGz(data)]]);
}

export function buildBundle({ platform, nodeArchive: given, nodeVersion = process.versions.node }) {
  if (!PLATFORMS.includes(platform)) throw new Error(`unknown platform '${platform}'; use one of ${PLATFORMS.join(', ')}`);
  const engine = join(ROOT, 'build', 'engine');
  if (!existsSync(join(engine, 'bin', 'onecrew.js'))) throw new Error('build/engine is missing: run node scripts/release/build-packages.mjs --only npm first');
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const windows = platform.startsWith('win-');
  const { program, licence } = runtimeOf(given ?? nodeArchive(platform, nodeVersion), windows);
  const runtime = windows ? 'node.exe' : 'node';
  const entries = [
    { path: windows ? 'bin/onecrew.cmd' : 'bin/onecrew', data: windows ? WINDOWS_LAUNCHER : LAUNCHER, mode: 0o755 },
    { path: `node/${runtime}`, data: program, mode: 0o755 },
    { path: 'node/LICENSE', data: licence },
    { path: 'RUNTIME.txt', data: `Node.js ${nodeVersion} (${platform}) is bundled as node/${runtime}, a separate file. This is not a runtime-free build.\n` },
    ...filesOf(engine, 'engine'),
  ];
  mkdirSync(OUT, { recursive: true });
  const top = `onecrewos-cli-${version}-${platform}`;
  const files = [join(OUT, `${top}.tar.gz`)];
  writeFileSync(files[0], tarGz(entries.map((e) => ({ ...e, path: `${top}/${e.path}` }))));
  if (platform.startsWith('linux-')) {
    const brand = JSON.parse(readFileSync(join(ROOT, 'brand.json'), 'utf8'));
    const cpu = platform.slice('linux-'.length);
    files.push(join(OUT, `onecrewos-cli_${version}_${cpu === 'x64' ? 'amd64' : cpu}.deb`));
    writeFileSync(files[1], debPackage({ version, cpu, entries, brand }));
  }
  return { files, version, platform };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = args(process.argv.slice(2));
  const here = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
  for (const platform of o.all ? PLATFORMS : [o.platform ?? here]) {
    const r = buildBundle({ platform, nodeArchive: o['node-archive'], ...(o['node-version'] ? { nodeVersion: o['node-version'] } : {}) });
    console.log(`built ${r.files.map((f) => basename(f)).join(' and ')} (Node bundled as a separate file)`);
  }
}
