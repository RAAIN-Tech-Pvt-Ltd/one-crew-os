/**
 * The module contract: what a plug-in module declares and what it receives when it loads.
 * Built-in, paid and outside modules use the same contract. The engine has no notion of "paid": a module that needs an
 * entitlement says so in `requires`, and the loader asks the license whether that entitlement is granted.
 *
 * A module package is a folder:
 *   onecrew-module.json   the manifest below
 *   onecrew-module.sig    {"kid": "...", "sig": "..."}: Ed25519 signature of the canonical manifest
 *   <files>            every file listed in `files`, each pinned by its sha256
 *
 * `main` is a single bundled ES module. The loader imports it from the exact bytes it verified, so the file cannot
 * be swapped between the check and the load; it may import Node built-ins but no relative files.
 */

export interface ModuleManifest {
  /** Lowercase id, also the namespace for its commands and RPC methods. */
  id: string;
  version: string;
  /** Supported engine versions, for example ">=0.1.0 <1.0.0". */
  engine: string;
  /** Entry file, relative to the package; must be listed in `files`. It exports `activate(ctx)`. */
  main: string;
  /** Entitlement the license must grant before the module loads. Absent for free modules. */
  requires?: string;
  description?: string;
  /** The commands the module adds, by name with a short summary. When present, the loader refuses any other. */
  commands?: Record<string, string>;
  /** What the module says it touches, shown to the person before it is added. The engine does not enforce it. */
  permissions?: { files?: string[]; network?: string[]; processes?: boolean };
  /** sha256 (hex) of every file in the package, by relative path with forward slashes. */
  files: Record<string, string>;
}

export interface ModuleCommand {
  /** Name without the namespace; it is registered as `<module id> <name>`. */
  name: string;
  summary: string;
  run(args: string[]): Promise<number> | number;
}

export type RpcHandler = (params: unknown) => Promise<unknown> | unknown;

export interface ModuleContext {
  readonly id: string;
  /** The verified package folder, for reading the module's own data files. */
  readonly dir: string;
  readonly engineVersion: string;
  /** Whether the current license grants an entitlement. Closed modules should also verify the token themselves. */
  hasEntitlement(entitlement: string): boolean;
  /** The current license token, for a module's own verification; null when signed out. */
  licenseToken(): string | null;
  addCommand(cmd: ModuleCommand): void;
  /** Registered as `<module id>.<name>`. */
  addRpc(name: string, handler: RpcHandler): void;
  /**
   * Call this module's own service on the onecrew platform, authenticated as this device. Only paths under
   * `/v1/m/<module id>/` are reachable, so a module can never call another module's service or the account API.
   * Absent when no platform is configured or the machine is not signed in.
   */
  platform?: PlatformCall;
}

export interface PlatformResponse {
  status: number;
  /** Parsed JSON body, or null when the body is not JSON. */
  json: unknown;
}

/** `path` is relative to the module's prefix, for example `blobs/work`. */
export type PlatformCall = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<PlatformResponse>;

export interface ModuleEntry {
  activate(ctx: ModuleContext): Promise<void> | void;
  deactivate?(): Promise<void> | void;
}

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const PATH = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._\/-]{1,200}$/;

/** Validate an untrusted manifest. Returns a reason when it is unusable. */
export function manifestProblem(m: unknown): string | null {
  if (!m || typeof m !== 'object') return 'manifest is not an object';
  const o = m as Record<string, unknown>;
  if (typeof o.id !== 'string' || !ID.test(o.id)) return 'bad id';
  if (typeof o.version !== 'string' || !parseVersion(o.version)) return 'bad version';
  if (typeof o.engine !== 'string' || !parseRange(o.engine)) return 'bad engine range';
  if (typeof o.main !== 'string' || !PATH.test(o.main)) return 'bad main';
  if (o.requires !== undefined && (typeof o.requires !== 'string' || !ID.test(o.requires))) return 'bad requires';
  if (o.commands !== undefined && (!o.commands || typeof o.commands !== 'object' || !Object.entries(o.commands).every(([n, d]) => /^[a-z][a-z0-9-]{0,39}$/.test(n) && typeof d === 'string' && d.length <= 200))) return 'bad commands';
  if (o.permissions !== undefined && !permissionsOk(o.permissions)) return 'bad permissions';
  if (!o.files || typeof o.files !== 'object' || Array.isArray(o.files)) return 'files missing';
  for (const [p, h] of Object.entries(o.files)) {
    if (!PATH.test(p) || p.includes('\\')) return `bad file path ${p}`;
    if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) return `bad hash for ${p}`;
  }
  if (!Object.hasOwn(o.files, o.main)) return 'main is not listed in files';
  return null;
}

function permissionsOk(p: unknown): boolean {
  if (!p || typeof p !== 'object') return false;
  const { files, network, processes } = p as Record<string, unknown>;
  const texts = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 300));
  return texts(files) && texts(network) && (processes === undefined || typeof processes === 'boolean');
}

type Version = [number, number, number];

export function parseVersion(v: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

type Comparator = { op: '>=' | '>' | '<=' | '<' | '='; v: Version };

function parseRange(range: string): Comparator[] | null {
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const out: Comparator[] = [];
  for (const p of parts) {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(p);
    const v = m && parseVersion(m[2]!);
    if (!m || !v) return null;
    out.push({ op: (m[1] ?? '=') as Comparator['op'], v });
  }
  return out;
}

/** Whether `version` satisfies a space-separated list of comparators (all must hold). */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  const cs = parseRange(range);
  if (!v || !cs) return false;
  return cs.every(({ op, v: w }) => {
    const c = cmp(v, w);
    return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : op === '<' ? c < 0 : c === 0;
  });
}
