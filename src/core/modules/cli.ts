/**
 * `onecrew login`, `onecrew license` and `onecrew modules`: sign this machine in, see what it is licensed for, and list,
 * install or trust modules.
 */
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { dataHome } from '../paths.ts';
import { BUILTIN_MODULES, isBuiltin } from './builtin.ts';
import { deviceId } from './device.ts';
import { TRUSTED_LICENSE_KEYS, TRUSTED_MODULE_KEYS, modulesHome } from './keys.ts';
import { LicenseManager } from './license-store.ts';
import { loadModules } from './loader.ts';
import { addPackage, describePackage, inspectPackage, keygen, outsideHome, outsideKeyring, publishers, readPublisher, removePackage, signPackage, trust, untrust } from './outside.ts';
import { PlatformClient, installPackage } from './platform-client.ts';
import { platformUrl } from './platform-address.ts';
import type { Keyring } from './sign.ts';

export const MODULE_VERBS = new Set(['login', 'license', 'modules']);

export const MODULES_HELP = `onecrew modules [list]                         every module: built in, installed, or from another publisher
onecrew modules sync                           install the modules your subscription includes
onecrew modules trust <publisher file>         trust another publisher's key
onecrew modules untrust <publisher>            stop trusting it; its modules stop loading
onecrew modules add <folder> [--yes]           show what a module from a trusted publisher does, then add it with --yes
onecrew modules remove <id>                    remove one you added
onecrew modules keygen <name> [--out <folder>] for authors: make your publisher file and private key
onecrew modules sign <folder> --key <file>     for authors: fill in the file hashes and sign the module`;

/** Whether `onecrew <id> ...` should go to a module: a built-in one, an installed one, or one from another publisher. */
export function moduleInstalled(id: string, home: string = dataHome()): boolean {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) return false;
  return isBuiltin(id) || [modulesHome(home), outsideHome(home)].some((root) => existsSync(join(root, id, 'onecrew-module.json')));
}

/**
 * `onecrew <module> [command] [args]`: load that one module (verified exactly as `onecrew modules` does), then run its
 * command. With no command, list what the module adds. A module that fails verification or lacks its entitlement
 * says why and nothing runs.
 */
export async function runInstalledModule(args: string[], json: boolean, engineVersion: string, opts: ModuleVerbOptions = {}): Promise<number> {
  const out = opts.out ?? ((t: string) => process.stdout.write(t + '\n'));
  const home = dataHome();
  const dev = deviceId(home);
  const base = opts.platform !== undefined ? opts.platform : platformUrl();
  const client = base ? new PlatformClient(base) : null;
  const manager = new LicenseManager({ keyring: opts.licenseKeys ?? TRUSTED_LICENSE_KEYS, deviceId: dev, home, ...(client ? { source: client } : {}), ...(opts.clock ? { clock: opts.clock } : {}) });
  if (client && manager.secret() && manager.needsRefresh()) await manager.refresh();
  const [id, name, ...rest] = args as [string, string | undefined, ...string[]];
  const secret = manager.secret();
  const reg = await loadModules({
    builtin: BUILTIN_MODULES, roots: [modulesHome(home)], outside: { root: outsideHome(home), keyring: outsideKeyring(home) },
    only: [id], keyring: opts.moduleKeys ?? TRUSTED_MODULE_KEYS, engineVersion,
    hasEntitlement: (e) => manager.has(e), licenseToken: () => manager.token(),
    platformFor: (m) => (client && secret ? (method, path, body) => client.moduleCall(dev, secret, m, method, path, body) : undefined),
  });
  try {
    const record = reg.modules.find((m) => m.id === id);
    if (!record || record.status !== 'loaded') {
      out(`${id} is installed but cannot run: ${record?.reason ?? 'not found'}.`);
      return 1;
    }
    const cmds = [...reg.commands.values()].filter((c) => c.module === id);
    const cmd = name && name !== 'help' && name !== '--help' ? reg.command(id, name) : undefined;
    if (!cmd) {
      if (name && name !== 'help' && name !== '--help') out(`${id} has no command ${name}.`);
      out(`onecrew ${id} ${record.version}`);
      for (const c of cmds) out(`  onecrew ${id} ${c.name.padEnd(14)} ${c.summary}`);
      return name && name !== 'help' && name !== '--help' ? 2 : 0;
    }
    return await cmd.run(json ? [...rest, '--json'] : rest);
  } finally {
    await reg.unloadAll();
  }
}

export interface ModuleVerbOptions {
  out?: (t: string) => void;
  /** Tests and development builds only; the shipped CLI always uses the compiled-in keys. */
  licenseKeys?: Keyring;
  moduleKeys?: Keyring;
  platform?: string | null;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
}

export async function runModuleVerb(args: string[], json: boolean, engineVersion: string, opts: ModuleVerbOptions = {}): Promise<number> {
  const out = opts.out ?? ((t: string) => process.stdout.write(t + '\n'));
  const home = dataHome();
  const dev = deviceId(home);
  const base = opts.platform !== undefined ? opts.platform : platformUrl();
  const client = base ? new PlatformClient(base) : null;
  const licenseKeys = opts.licenseKeys ?? TRUSTED_LICENSE_KEYS;
  const moduleKeys = opts.moduleKeys ?? TRUSTED_MODULE_KEYS;
  const manager = new LicenseManager({ keyring: licenseKeys, deviceId: dev, home, ...(client ? { source: client } : {}), ...(opts.clock ? { clock: opts.clock } : {}) });
  const [verb, sub = verb === 'modules' ? 'list' : 'status'] = args;
  const noPlatform = () => {
    out('No onecrew platform is configured for this build, so there is nothing to sign in to yet. Only sync, share links and paid modules need one.');
    return 1;
  };

  if (verb === 'login') {
    if (!client) return noPlatform();
    const start = await client.startLogin(dev, hostname().slice(0, 80));
    out(`To link this terminal, open ${start.verification_uri} and enter the code ${start.user_code}`);
    out(`The code works for ${Math.round(start.expires_in / 60)} minutes. Waiting...`);
    const done = await client.finishLogin(start, opts.sleep);
    const c = manager.install(done.token, done.secret);
    if (c.state !== 'valid') {
      out(`Sign-in finished, but the license did not verify (${c.reason}). Nothing was stored.`);
      return 1;
    }
    out(c.claims!.ent.length ? `Signed in. Plan: ${c.claims!.plan}. Run onecrew modules sync to install your paid modules.` : 'Signed in. Sync and share links work now: onecrew sync push, onecrew reports share.');
    return 0;
  }

  if (verb === 'license') {
    if (sub === 'sign-out') {
      manager.signOut();
      out('Signed out on this machine. Sync, share links and paid modules stop; everything else keeps working.');
      return 0;
    }
    if (sub === 'refresh') {
      if (!client) return noPlatform();
      const r = await manager.refresh();
      out(r.outcome === 'token' ? 'License refreshed.' : r.outcome === 'revoked' ? `License removed: ${r.reason}.` : `Could not reach the platform; the current license keeps working until its offline end.`);
    } else if (sub !== 'status') {
      out('usage: onecrew license [status|refresh|sign-out]');
      return 2;
    }
    const c = manager.check();
    if (json) {
      out(JSON.stringify({ state: c.state, reason: c.reason ?? null, plan: c.claims?.plan ?? null, entitlements: c.claims?.ent ?? [], refreshAt: c.claims?.exp ?? null, endsAt: c.claims?.grace ?? null }));
      return 0;
    }
    if (!c.claims || c.state === 'invalid') {
      out(`Free and open source: everything except paid modules is on. Not signed in on this machine${c.reason && c.reason !== 'not signed in' ? ` (${c.reason})` : ''}.`);
      return 0;
    }
    const when = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
    if (!c.claims.ent.length) { out('Signed in, with no paid plan. Everything except paid modules is on.'); return 0; }
    out(`Plan: ${c.claims.plan} (${c.state})`);
    out(`Paid modules: ${c.claims.ent.join(', ')}`);
    out(`Refresh due ${when(c.claims.exp)}; works offline until ${when(c.claims.grace)}.`);
    return 0;
  }

  if (sub === 'sync') {
    if (!client) return noPlatform();
    const secret = manager.secret();
    if (!secret) {
      out('Not signed in. Run onecrew login first.');
      return 1;
    }
    if (manager.needsRefresh()) await manager.refresh();
    const list = await client.listModules(dev, secret);
    let failed = 0;
    for (const m of list) {
      const r = installPackage(modulesHome(home), await client.downloadModule(dev, secret, m.id, m.version), moduleKeys);
      if (r.ok) out(`installed ${r.id} ${r.version}`);
      else {
        failed++;
        out(`skipped ${m.id} ${m.version}: ${r.reason}`);
      }
    }
    if (!list.length) out('Your account has no modules to download. The built-in ones are already here: onecrew modules');
    return failed ? 1 : 0;
  }
  if (sub !== 'list') return manageOutside(sub, args.slice(2), engineVersion, home, out);

  const reg = await loadModules({ builtin: BUILTIN_MODULES, roots: [modulesHome(home)], outside: { root: outsideHome(home), keyring: outsideKeyring(home) }, keyring: moduleKeys, engineVersion, hasEntitlement: (e) => manager.has(e), licenseToken: () => manager.token() });
  await reg.unloadAll();
  if (json) {
    out(JSON.stringify(reg.modules));
    return 0;
  }
  for (const m of reg.modules) out(`${m.status === 'loaded' ? 'loaded  ' : 'disabled'}  ${m.origin.padEnd(8)}  ${m.id} ${m.version}${m.reason ? `: ${m.reason}` : m.origin === 'built-in' ? `: ${BUILTIN_MODULES.find((b) => b.id === m.id)!.description}` : ''}`);
  return 0;
}

/** Trust, add, remove and, for authors, make modules of other publishers. */
function manageOutside(sub: string, args: string[], engineVersion: string, home: string, out: (t: string) => void): number {
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const has = (n: string): boolean => { const i = args.indexOf(n); if (i >= 0) args.splice(i, 1); return i >= 0; };
  const usage = () => { out(MODULES_HELP); return 2; };
  try {
    switch (sub) {
      case 'trust': {
        if (!args[0]) return usage();
        const p = readPublisher(resolve(args[0]));
        trust(p, home);
        out(`You now trust modules signed by ${p.publisher} (${p.kid}). Compare that id with the one the publisher shows. To undo: onecrew modules untrust ${p.kid}`);
        return 0;
      }
      case 'untrust': {
        if (!args[0]) return usage();
        const gone = untrust(args[0], home);
        out(gone.length ? `No longer trusted: ${gone.map((p) => `${p.publisher} (${p.kid})`).join(', ')}. Their modules stop loading.` : `No trusted publisher is called ${args[0]}. Trusted: ${publishers(home).map((p) => `${p.publisher} (${p.kid})`).join(', ') || 'none'}.`);
        return gone.length ? 0 : 1;
      }
      case 'add': {
        const yes = has('--yes');
        if (!args[0]) return usage();
        const folder = resolve(args[0]);
        for (const l of describePackage(inspectPackage(folder, engineVersion, home))) out(l);
        if (!yes) { out(`Nothing was added. If you agree: onecrew modules add ${args[0]} --yes`); return 0; }
        const m = addPackage(folder, engineVersion, home);
        out(`Added. See what it does: onecrew ${m.id}`);
        return 0;
      }
      case 'remove': {
        if (!args[0]) return usage();
        const done = removePackage(args[0], home);
        out(done ? `Removed ${args[0]}.` : `No module from another publisher is called ${args[0]}.`);
        return done ? 0 : 1;
      }
      case 'keygen': {
        const folder = resolve(flag('--out') ?? '.');
        if (!args.length) return usage();
        const k = keygen(args.join(' '), folder);
        out(`${k.publicFile}   give this to people who should trust you (id ${k.kid})\n${k.privateFile}   keep this private: whoever has it can sign as you`);
        return 0;
      }
      case 'sign': {
        const key = flag('--key');
        if (!args[0] || !key) return usage();
        const m = signPackage(resolve(args[0]), resolve(key));
        out(`Signed ${m.id} ${m.version}: ${Object.keys(m.files).length} file(s).`);
        return 0;
      }
      default: return usage();
    }
  } catch (e) {
    out(`onecrew modules ${sub}: ${(e as Error).message}`);
    return 1;
  }
}
