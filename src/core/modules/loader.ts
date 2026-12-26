/**
 * The module loader. Built-in modules are part of the engine and load as they are. For each installed package folder it:
 *   1. reads and validates the manifest,
 *   2. verifies the manifest signature against the trusted keyring (unsigned or altered packages never load),
 *   3. checks every listed file against its pinned sha256,
 *   4. checks the engine version range,
 *   5. checks the entitlement the module requires, if any,
 *   6. imports `main` from the verified bytes and calls `activate` with a namespaced context.
 * Any failure disables only that module and says why; the engine and other modules keep working.
 *
 * A package from another publisher is checked the same way against the keys this person trusts (outside.ts). It never
 * gets the license, an entitlement or the platform, and it cannot need a license or take a built-in module's id.
 */
import { jsonNamed } from '../named-file.ts';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { builtinDir, isBuiltin, type BuiltinModule } from './builtin.ts';
import { canonicalJson, sha256, verifySignature, type Keyring } from './sign.ts';
import { manifestProblem, satisfies, type ModuleCommand, type PlatformCall, type ModuleContext, type ModuleEntry, type ModuleManifest, type RpcHandler } from './contract.ts';

export const MANIFEST = 'onecrew-module.json';
export const SIGNATURE = 'onecrew-module.sig';

/** Where a module came from: with onecrew, from the onecrew platform, or from another publisher. */
export type ModuleOrigin = 'built-in' | 'platform' | 'outside';

export interface LoadedModule {
  id: string;
  origin: ModuleOrigin;
  version: string;
  dir: string;
  status: 'loaded' | 'disabled';
  reason?: string;
  requires?: string;
}

export interface RegisteredCommand extends ModuleCommand {
  module: string;
}

export class ModuleRegistry {
  readonly commands = new Map<string, RegisteredCommand>();
  readonly rpc = new Map<string, RpcHandler>();
  readonly modules: LoadedModule[] = [];
  readonly entries = new Map<string, ModuleEntry>();

  /** Commands as `<module> <name>`. */
  command(module: string, name: string): RegisteredCommand | undefined {
    return this.commands.get(`${module} ${name}`);
  }

  async unloadAll(): Promise<void> {
    for (const [, e] of this.entries) await e.deactivate?.();
    this.entries.clear();
    this.commands.clear();
    this.rpc.clear();
  }
}

export interface LoadOptions {
  /** The modules that ship with the engine. */
  builtin?: readonly BuiltinModule[];
  /** Folders that each contain module package folders from the platform. */
  roots: string[];
  keyring: Keyring;
  /** Packages from other publishers, checked against the keys this person trusts. */
  outside?: { root: string; keyring: Keyring };
  engineVersion: string;
  hasEntitlement(entitlement: string): boolean;
  licenseToken?(): string | null;
  registry?: ModuleRegistry;
  /** Load only the packages in these folders (by folder name). */
  only?: string[];
  /** Builds a module's scoped platform caller; absent when there is no platform or no sign-in. */
  platformFor?(moduleId: string): PlatformCall | undefined;
}

export async function loadModules(opts: LoadOptions): Promise<ModuleRegistry> {
  const reg = opts.registry ?? new ModuleRegistry();
  for (const b of opts.builtin ?? []) {
    if (opts.only && !opts.only.includes(b.id)) continue;
    const record: LoadedModule = { id: b.id, origin: 'built-in', version: opts.engineVersion, dir: builtinDir(b.id), status: 'disabled' };
    await start(record, () => b.load(), opts, reg);
  }
  for (const root of opts.roots) {
    for (const dir of packageDirs(root)) {
      if (opts.only && !opts.only.some((n) => dir === join(root, n))) continue;
      await loadOne(dir, 'platform', opts.keyring, opts, reg);
    }
  }
  if (opts.outside) {
    for (const dir of packageDirs(opts.outside.root)) {
      if (opts.only && !opts.only.some((n) => dir === join(opts.outside!.root, n))) continue;
      await loadOne(dir, 'outside', opts.outside.keyring, opts, reg);
    }
  }
  return reg;
}

function packageDirs(root: string): string[] {
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return [];
  }
  return names.map((n) => join(root, n)).filter((d) => {
    try {
      return statSync(d).isDirectory() && statSync(join(d, MANIFEST)).isFile();
    } catch {
      return false;
    }
  });
}

async function loadOne(dir: string, origin: ModuleOrigin, keyring: Keyring, opts: LoadOptions, reg: ModuleRegistry): Promise<void> {
  const record: LoadedModule = { id: '?', origin, version: '?', dir, status: 'disabled' };
  const fail = (reason: string) => {
    record.reason = reason;
    reg.modules.push(record);
  };

  const checked = verifyPackage(dir, keyring);
  if ('error' in checked) {
    if (checked.manifest) {
      record.id = checked.manifest.id;
      record.version = checked.manifest.version;
    }
    return fail(checked.error);
  }
  const { manifest, mainBytes } = checked;
  record.id = manifest.id;
  record.version = manifest.version;
  if (manifest.requires) record.requires = manifest.requires;
  if (isBuiltin(manifest.id)) return fail(`${manifest.id} is the name of a built-in module`);
  if (reg.modules.some((m) => m.id === manifest.id && m.status === 'loaded')) return fail('another module with this id is already loaded');

  if (!satisfies(opts.engineVersion, manifest.engine)) return fail(`needs engine ${manifest.engine}, this is ${opts.engineVersion}`);
  if (manifest.requires && origin === 'outside') return fail('a module from another publisher cannot need a license');
  if (manifest.requires && !opts.hasEntitlement(manifest.requires)) return fail(`needs the ${manifest.requires} entitlement; the current license does not grant it`);

  await start(record, async () => {
    const mod = (await import(`data:text/javascript;base64,${mainBytes.toString('base64')}`)) as Partial<ModuleEntry> & { default?: Partial<ModuleEntry> };
    const e = typeof mod.activate === 'function' ? mod : mod.default;
    if (!e || typeof e.activate !== 'function') throw new Error('main does not export activate');
    return e as ModuleEntry;
  }, opts, reg, manifest.commands);
}

/** Activate a module with a context of its own, and register what it adds. */
async function start(record: LoadedModule, load: () => Promise<ModuleEntry>, opts: LoadOptions, reg: ModuleRegistry, declared?: ModuleManifest['commands']): Promise<void> {
  const { id } = record;
  const own = record.origin !== 'outside';
  const commands: RegisteredCommand[] = [];
  const rpc: [string, RpcHandler][] = [];
  const platform = own ? opts.platformFor?.(id) : undefined;
  const ctx: ModuleContext = {
    ...(platform ? { platform } : {}),
    id,
    dir: record.dir,
    engineVersion: opts.engineVersion,
    hasEntitlement: (e) => own && opts.hasEntitlement(e),
    licenseToken: () => (own ? opts.licenseToken?.() ?? null : null),
    addCommand: (c) => {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(c.name)) throw new Error(`bad command name ${c.name}`);
      if (declared && !Object.hasOwn(declared, c.name)) throw new Error(`it adds a command its manifest does not declare: ${c.name}`);
      commands.push({ ...c, module: id });
    },
    addRpc: (name, handler) => {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(name)) throw new Error(`bad rpc name ${name}`);
      rpc.push([`${id}.${name}`, handler]);
    },
  };

  reg.modules.push(record);
  try {
    const entry = await load();
    await entry.activate(ctx);
    reg.entries.set(id, entry);
  } catch (e) {
    record.reason = `failed to start: ${(e as Error).message}`;
    return;
  }
  for (const c of commands) reg.commands.set(`${c.module} ${c.name}`, c);
  for (const [k, h] of rpc) reg.rpc.set(k, h);
  record.status = 'loaded';
}

export type PackageCheck = { manifest: ModuleManifest; mainBytes: Buffer } | { error: string; manifest?: ModuleManifest };

/** Steps 1 to 3: a valid manifest, signed by a trusted key, with every listed file matching its hash. */
export function verifyPackage(dir: string, keyring: Keyring): PackageCheck {
  let manifest: ModuleManifest;
  try {
    const raw: unknown = jsonNamed(join(dir, MANIFEST));
    const problem = manifestProblem(raw);
    if (problem) return { error: `invalid manifest: ${problem}` };
    manifest = raw as ModuleManifest;
  } catch (e) {
    return { error: `unreadable manifest: ${(e as Error).message}` };
  }
  let sig: { kid?: unknown; sig?: unknown };
  try {
    sig = JSON.parse(readFileSync(join(dir, SIGNATURE), 'utf8')) as typeof sig;
  } catch {
    return { error: 'not signed', manifest };
  }
  if (typeof sig.kid !== 'string' || typeof sig.sig !== 'string' || !verifySignature(keyring, sig.kid, canonicalJson(manifest), sig.sig)) {
    return { error: 'signature does not verify against a trusted key', manifest };
  }
  let mainBytes: Buffer | null = null;
  for (const [rel, hash] of Object.entries(manifest.files)) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(dir, ...rel.split('/')));
    } catch {
      return { error: `missing file ${rel}`, manifest };
    }
    if (sha256(bytes) !== hash) return { error: `file ${rel} was altered`, manifest };
    if (rel === manifest.main) mainBytes = bytes;
  }
  if (!mainBytes) return { error: 'main is missing', manifest };
  return { manifest, mainBytes };
}
