/**
 * Sync and handoff across machines, end-to-end encrypted. The work map, journal, handoffs (the repository's work map folder, or the
 * folder you name) and onecrew's repository settings (`.onecrew/*.json`) are packed, encrypted on this machine with a key
 * derived from your sync passphrase, and stored on the onecrew platform as ciphertext. The platform sees only random
 * names, sizes and times: not file names, not contents, not the passphrase. Lose the passphrase and the data is gone.
 *
 *   onecrew sync push [--dir <folder>] [--force]   encrypt and upload this repository's work state
 *   onecrew sync pull [--dir <folder>] [--force]   download, decrypt and write it (local edits are backed up first)
 *   onecrew sync status                          what is stored remotely, and whether this copy is behind or ahead
 *
 * Passphrase: ONECREW_SYNC_PASSPHRASE (12+ characters). The same passphrase on every machine.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { platformMissing } from '../../core/modules/platform-address.ts';
import { readJson } from '../../core/state.ts';
import { type Ctx, args, command, dataHome, git, out, repoRoot, sha256, writeJson, workDir } from '../_shared/kit.ts';

const MAX_BUNDLE = 4 * 1024 * 1024;
const KDF = { N: 1 << 15, r: 8, p: 1 };

interface Remote {
  rev: number;
  data: string;
  updatedAt: number;
}

interface LocalState {
  rev: number;
  hash: string;
}

type Call = NonNullable<Ctx['platform']>;

function passphrase(): string {
  const p = process.env.ONECREW_SYNC_PASSPHRASE ?? '';
  if (p.length < 12) throw new Error('set ONECREW_SYNC_PASSPHRASE (12+ characters, the same on every machine); it never leaves this machine');
  return p;
}

/** The vault salt is stored on the platform in the clear (it is not secret); created on first push. */
async function vaultKey(call: Call, create: boolean): Promise<Buffer> {
  let r = await call('GET', 'vault');
  if (r.status === 404 && create) r = await call('PUT', 'vault', { salt: randomBytes(16).toString('base64') });
  if (r.status !== 200) throw new Error(r.status === 404 ? 'nothing has been pushed from any machine yet' : `the platform answered ${r.status}: ${JSON.stringify(r.json).slice(0, 200)}`);
  const salt = Buffer.from(String((r.json as { salt?: string }).salt ?? ''), 'base64');
  if (salt.length !== 16) throw new Error('the vault salt is malformed');
  return scryptSync(passphrase(), salt, 32, { ...KDF, maxmem: 64 * 1024 * 1024 });
}

/** A name the platform cannot read: HMAC of the repository identity under the vault key. */
function blobName(key: Buffer, root: string): string {
  const origin = git(root, ['remote', 'get-url', 'origin'], { allowFail: true }).trim().replace(/\.git$/, '').replace(/^git@([^:]+):/, 'https://$1/');
  return createHmac('sha256', key).update(`repo:${origin || basename(root)}`).digest('hex').slice(0, 48);
}

function encrypt(key: Buffer, plain: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]).toString('base64');
}

function decrypt(key: Buffer, data: string, aad: string): Buffer {
  const b = Buffer.from(data, 'base64');
  if (b[0] !== 1 || b.length < 29) throw new Error('unknown sync format');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 13));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(13, 29));
  try {
    return Buffer.concat([d.update(b.subarray(29)), d.final()]);
  } catch {
    throw new Error('cannot decrypt: wrong passphrase, or the data was altered');
  }
}

function walk(dir: string, outList: string[] = []): string[] {
  if (!existsSync(dir)) return outList;
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, outList);
    else if (st.isFile() && n !== '.lock' && !n.endsWith('.tmp')) outList.push(p);
  }
  return outList;
}

/** What is synced: the work folder, and onecrew's own JSON settings in .onecrew/ (not evidence, not module state). */
function collect(root: string, dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const paths = [...walk(join(root, dir)), ...(existsSync(join(root, '.onecrew')) ? readdirSync(join(root, '.onecrew')).filter((n) => n.endsWith('.json')).map((n) => join(root, '.onecrew', n)) : [])];
  let total = 0;
  for (const p of paths) {
    const b = readFileSync(p);
    total += b.length;
    if (total > MAX_BUNDLE) throw new Error(`more than ${MAX_BUNDLE / 1024 / 1024} MB to sync; keep large files out of ${dir}`);
    files[relative(root, p).split(sep).join('/')] = b.toString('base64');
  }
  return files;
}

function bundleHash(files: Record<string, string>): string {
  return sha256(Object.keys(files).sort().map((k) => `${k}\0${files[k]}`).join('\0'));
}

function localStateFile(root: string): string {
  return join(dataHome(), 'sync', `${basename(root)}-${sha256(root).slice(0, 8)}.json`);
}

function needPlatform(ctx: Ctx): Call {
  if (!ctx.platform) throw new Error(platformMissing('sync through our server', 'Sync through a folder all your computers reach: onecrew sync cloud on --folder <folder>. The work map itself travels with git'));
  return ctx.platform;
}

export function activate(ctx: Ctx): void {
  command(ctx, 'push', 'encrypt and upload this repository\'s work map, handoffs, journal and onecrew settings', async (argv) => {
    const p = args(argv, ['force'], ['dir']);
    const call = needPlatform(ctx);
    const root = repoRoot();
    const dir = p.str('dir') ?? workDir(root);
    const key = await vaultKey(call, true);
    const name = blobName(key, root);
    const files = collect(root, dir);
    if (!Object.keys(files).length) throw new Error(`nothing to sync in ${dir}/`);
    const hash = bundleHash(files);
    const state = readJson<LocalState>(localStateFile(root), { rev: 0, hash: '' });
    const head = await call('GET', `blobs/${name}`);
    const remoteRev = head.status === 200 ? (head.json as Remote).rev : 0;
    if (remoteRev > state.rev && !p.has('force')) throw new Error(`another machine pushed (remote revision ${remoteRev}, this copy has ${state.rev}); run onecrew sync pull first, or --force to overwrite`);
    if (hash === state.hash && remoteRev === state.rev) {
      out('Already up to date.');
      return 0;
    }
    const data = encrypt(key, Buffer.from(JSON.stringify({ v: 1, at: Date.now(), files })), name);
    const r = await call('PUT', `blobs/${name}`, { data, ifRev: p.has('force') ? remoteRev : state.rev });
    if (r.status === 409) throw new Error('another machine pushed a moment ago; run onecrew sync pull first');
    if (r.status !== 200) throw new Error(`the platform answered ${r.status}: ${JSON.stringify(r.json).slice(0, 200)}`);
    const rev = (r.json as { rev: number }).rev;
    writeJson(localStateFile(root), { rev, hash });
    out(`Pushed ${Object.keys(files).length} files (${Math.round((data.length * 3) / 4 / 1024)} KB encrypted), revision ${rev}.`);
    return 0;
  });

  command(ctx, 'pull', 'download, decrypt and write the work state; local edits are backed up first', async (argv) => {
    const p = args(argv, ['force'], ['dir']);
    const call = needPlatform(ctx);
    const root = repoRoot();
    const key = await vaultKey(call, false);
    const name = blobName(key, root);
    const r = await call('GET', `blobs/${name}`);
    if (r.status === 404) throw new Error('nothing pushed for this repository yet');
    if (r.status !== 200) throw new Error(`the platform answered ${r.status}`);
    const remote = r.json as Remote;
    const bundle = JSON.parse(decrypt(key, remote.data, name).toString('utf8')) as { files: Record<string, string> };
    const state = readJson<LocalState>(localStateFile(root), { rev: 0, hash: '' });
    const local = collect(root, p.str('dir') ?? workDir(root));
    const localChanged = state.hash && bundleHash(local) !== state.hash;
    if (localChanged && !p.has('force')) throw new Error('this copy has changes that were never pushed; push them first, or --force (they are backed up)');
    const backup = join(dataHome(), 'sync', 'backup', `${basename(root)}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    let written = 0;
    for (const [rel, b64] of Object.entries(bundle.files)) {
      if (rel.split('/').some((s) => s === '..' || s === '') || rel.startsWith('/')) throw new Error(`refusing unsafe path ${rel}`);
      const target = join(root, ...rel.split('/'));
      const next = Buffer.from(b64, 'base64');
      if (existsSync(target)) {
        const cur = readFileSync(target);
        if (cur.equals(next)) continue;
        mkdirSync(dirname(join(backup, rel)), { recursive: true });
        writeFileSync(join(backup, rel), cur);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, next);
      written++;
    }
    writeJson(localStateFile(root), { rev: remote.rev, hash: bundleHash(collect(root, p.str('dir') ?? workDir(root))) });
    out(`Pulled revision ${remote.rev}: ${written} files updated${written ? ` (previous versions in ${backup})` : ''}.`);
    return 0;
  });

  command(ctx, 'status', 'what is stored remotely, and whether this copy is behind or ahead', async () => {
    const call = needPlatform(ctx);
    const root = repoRoot();
    const key = await vaultKey(call, false);
    const name = blobName(key, root);
    const r = await call('GET', `blobs/${name}`);
    const state = readJson<LocalState>(localStateFile(root), { rev: 0, hash: '' });
    const changed = state.hash !== '' && bundleHash(collect(root, workDir(root))) !== state.hash;
    if (r.status === 404) out('Nothing pushed for this repository yet.');
    else {
      const remote = r.json as Remote;
      out(`Remote revision ${remote.rev} (${new Date(remote.updatedAt * 1000).toISOString().slice(0, 16)}); this copy is at ${state.rev}${remote.rev > state.rev ? ': pull' : changed ? ', with local changes: push' : ', up to date'}.`);
    }
    return 0;
  });
}
