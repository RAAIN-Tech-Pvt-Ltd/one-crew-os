/**
 * Modules from other publishers. A person chooses which publishers to trust: `onecrew modules trust <publisher file>`
 * keeps the publisher's public key here, apart from the keys compiled into the engine, and `onecrew modules add
 * <folder>` installs a package one of those publishers signed. What such a module may do is limited in loader.ts.
 *
 * For authors, `modules keygen` makes a key pair and `modules sign` fills in the file hashes and signs a package.
 */
import { createPrivateKey, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { dataHome } from '../paths.ts';
import { isBuiltin } from './builtin.ts';
import { manifestProblem, satisfies, type ModuleManifest } from './contract.ts';
import { writePrivate } from './device.ts';
import { MANIFEST, SIGNATURE, verifyPackage } from './loader.ts';
import { b64url, canonicalJson, fromB64url, sha256, type Keyring } from './sign.ts';

export interface Publisher {
  /** A short fingerprint of the key, so the key cannot be swapped under the same id. */
  kid: string;
  publisher: string;
  key: string;
}

export const outsideHome = (home: string = dataHome()): string => join(home, 'outside-modules');
const trustFile = (home: string): string => join(home, 'module-publishers.json');
export const fingerprint = (key: string): string => `p-${sha256(key).slice(0, 16)}`;

export function publishers(home: string = dataHome()): Publisher[] {
  try {
    const list = JSON.parse(readFileSync(trustFile(home), 'utf8')) as unknown;
    return Array.isArray(list) ? list.filter((p): p is Publisher => publisherProblem(p) === null) : [];
  } catch {
    return [];
  }
}

export const outsideKeyring = (home: string = dataHome()): Keyring => Object.fromEntries(publishers(home).map((p) => [p.kid, p.key]));

function publisherProblem(p: unknown): string | null {
  const o = (p ?? {}) as Record<string, unknown>;
  if (typeof o.publisher !== 'string' || !/^[^\u0000-\u001f\u007f]{1,80}$/.test(o.publisher)) return 'it names no publisher';
  if (typeof o.key !== 'string' || fromB64url(o.key)?.length !== 32) return 'it holds no public key';
  if (o.kid !== fingerprint(o.key)) return 'its key id does not match its key';
  return null;
}

export function readPublisher(file: string): Publisher {
  let p: unknown;
  try {
    p = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
  const problem = publisherProblem(p);
  if (problem) throw new Error(`${file} is not a publisher file: ${problem}`);
  const { kid, publisher, key } = p as Publisher;
  return { kid, publisher, key };
}

export function trust(p: Publisher, home: string = dataHome()): void {
  writePrivate(trustFile(home), JSON.stringify([...publishers(home).filter((x) => x.kid !== p.kid), p], null, 2) + '\n');
}

/** Stop trusting a publisher, by name or key id. Its modules stay on disk and stop loading. */
export function untrust(who: string, home: string = dataHome()): Publisher[] {
  const all = publishers(home);
  const gone = all.filter((p) => p.kid === who || p.publisher === who);
  if (gone.length) writePrivate(trustFile(home), JSON.stringify(all.filter((p) => !gone.includes(p)), null, 2) + '\n');
  return gone;
}

/** A package read and checked, not installed: who signed it and what it says it does. */
export function inspectPackage(folder: string, engineVersion: string, home: string = dataHome()): { manifest: ModuleManifest; publisher: Publisher } {
  const checked = verifyPackage(folder, outsideKeyring(home));
  if ('error' in checked) throw new Error(checked.error === 'signature does not verify against a trusted key' ? 'it is signed by a publisher you do not trust. Get the publisher file from a source you believe, then: onecrew modules trust <publisher file>' : checked.error);
  const { manifest } = checked;
  if (isBuiltin(manifest.id)) throw new Error(`${manifest.id} is the name of a built-in module`);
  if (manifest.requires) throw new Error('a module from another publisher cannot need a license');
  if (!manifest.commands) throw new Error('its manifest does not declare the commands it adds');
  if (!satisfies(engineVersion, manifest.engine)) throw new Error(`it needs engine ${manifest.engine}, this is ${engineVersion}`);
  const { kid } = JSON.parse(readFileSync(join(folder, SIGNATURE), 'utf8')) as { kid: string };
  return { manifest, publisher: publishers(home).find((p) => p.kid === kid)! };
}

export function describePackage({ manifest: m, publisher: p }: ReturnType<typeof inspectPackage>): string[] {
  const list = (v: string[] | undefined) => (v?.length ? v.join(', ') : 'none');
  return [
    `${m.id} ${m.version}${m.description ? `: ${m.description}` : ''}`,
    `  publisher  ${p.publisher} (${p.kid})`,
    ...Object.entries(m.commands ?? {}).map(([n, d]) => `  adds       onecrew ${m.id} ${n}   ${d}`),
    `  files      ${list(m.permissions?.files)}`,
    `  network    ${list(m.permissions?.network)}`,
    `  processes  ${m.permissions?.processes ? 'starts other programs' : 'none'}`,
    'The publisher states the files, hosts and programs above. onecrew does not enforce them: the module runs with your rights.',
  ];
}

/** Copy a checked package in, check the copy, then swap it into place. */
export function addPackage(folder: string, engineVersion: string, home: string = dataHome()): ModuleManifest {
  const { manifest } = inspectPackage(folder, engineVersion, home);
  const root = outsideHome(home);
  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, `.stage-${manifest.id}-`));
  try {
    for (const rel of [MANIFEST, SIGNATURE, ...Object.keys(manifest.files)]) cpSync(join(folder, ...rel.split('/')), join(stage, ...rel.split('/')), { recursive: true });
    const again = verifyPackage(stage, outsideKeyring(home));
    if ('error' in again) throw new Error(again.error);
    const target = join(root, manifest.id);
    rmSync(target, { recursive: true, force: true });
    renameSync(stage, target);
    return manifest;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function removePackage(id: string, home: string = dataHome()): boolean {
  const target = join(outsideHome(home), id);
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(id) || !existsSync(target)) return false;
  rmSync(target, { recursive: true, force: true });
  return true;
}

// ---- for authors --------------------------------------------------------------------------------------------------

/** Make a publisher's key pair: `<folder>/publisher.json` to give away and `<folder>/publisher.key` to keep. */
export function keygen(publisher: string, folder: string): { publicFile: string; privateFile: string; kid: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' }).x as string;
  const p: Publisher = { kid: fingerprint(key), publisher, key };
  const problem = publisherProblem(p);
  if (problem) throw new Error(problem);
  const publicFile = join(folder, 'publisher.json');
  const privateFile = join(folder, 'publisher.key');
  for (const f of [publicFile, privateFile]) if (existsSync(f)) throw new Error(`${f} already exists`);
  mkdirSync(folder, { recursive: true });
  writePrivate(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
  writeFileSync(publicFile, JSON.stringify(p, null, 2) + '\n');
  return { publicFile, privateFile, kid: p.kid };
}

/** Fill in the hash of every file in a package folder and sign its manifest. */
export function signPackage(folder: string, privateFile: string): ModuleManifest {
  const file = join(folder, MANIFEST);
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as ModuleManifest;
  if (resolve(privateFile).startsWith(resolve(folder) + sep)) throw new Error('keep the private key outside the module folder: every file in it is part of the package');
  manifest.files = {};
  for (const f of walk(folder)) {
    const rel = relative(folder, f).split(sep).join('/');
    if (rel !== MANIFEST && rel !== SIGNATURE) manifest.files[rel] = sha256(readFileSync(f));
  }
  const problem = manifestProblem(manifest);
  if (problem) throw new Error(`invalid manifest: ${problem}`);
  if (!manifest.commands) throw new Error('declare the commands the module adds under "commands"');
  const key = createPrivateKey(readFileSync(privateFile, 'utf8'));
  const x = key.export({ format: 'jwk' }).x as string;
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(folder, SIGNATURE), JSON.stringify({ kid: fingerprint(x), sig: b64url(signBytes(null, Buffer.from(canonicalJson(manifest)), key)) }) + '\n');
  return manifest;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir).sort()) {
    if (n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
