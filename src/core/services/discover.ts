/**
 * The services one project runs, read from the files that declare them: a Compose file's services, a Procfile's
 * processes, or a list the person gave. A project with none is one stream, as before. This reads declarations only;
 * whether a service is up is the probe's answer, not the file's.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ServiceDef {
  name: string;
  /** The port the service listens on, when its declaration gives one. */
  port?: number;
  /** The folder it is built from, relative to the project, when a Compose service gives one in `build:`. */
  folder?: string;
  source: 'compose' | 'procfile' | 'config';
}

const COMPOSE_FILES = ['compose.yml', 'compose.yaml', 'docker-compose.yml', 'docker-compose.yaml'];
const indent = (l: string): number => l.length - l.trimStart().length;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** A build folder inside the project: `./api` gives `api`; one outside it, a URL or the project itself gives none. */
function setFolder(s: ServiceDef, raw: string): void {
  const v = raw.replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!v || v === '.' || v.includes('://') || v.startsWith('/') || /^[A-Za-z]:/.test(v) || v.split('/').includes('..')) return;
  s.folder = v;
}

/** The services of a Compose file, with the host port of each when it publishes one. Only `services:` is read. */
export function composeServices(text: string): ServiceDef[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const start = lines.findIndex((l) => /^services:\s*$/.test(l));
  if (start < 0) return [];
  const out: ServiceDef[] = [];
  let level = -1;
  let current: ServiceDef | undefined;
  let inPorts = false;
  let inBuild = false;
  for (const l of lines.slice(start + 1)) {
    const at = indent(l);
    if (at === 0) break;
    if (level < 0) level = at;
    if (at === level) {
      const m = /^([^\s:#]+):\s*(?:#.*)?$/.exec(l.trim());
      current = m && SAFE.test(m[1]!) ? { name: m[1]!, source: 'compose' } : undefined;
      if (current) out.push(current);
      inPorts = false;
      inBuild = false;
      continue;
    }
    if (!current) continue;
    const t = l.trim();
    if (at === level + 2 || at === level + 4) {
      if (/^ports:\s*$/.test(t) && at === level + 2) { inPorts = true; continue; }
      if (at === level + 2) inPorts = false;
      const build = at === level + 2 ? /^build:\s*(.*)$/.exec(t) : null;
      if (build) {
        inBuild = !build[1]!.trim();
        if (!inBuild) setFolder(current, build[1]!);
        continue;
      }
      if (at === level + 2) inBuild = false;
      const context = inBuild && at === level + 4 ? /^context:\s*(.+)$/.exec(t) : null;
      if (context) { setFolder(current, context[1]!); continue; }
    }
    if (inPorts && t.startsWith('-') && current.port === undefined) {
      // "127.0.0.1:8787:8787", "8080:80", "3000": the host side is the one a person can reach.
      const spec = t.slice(1).trim().replace(/^["']|["']$/g, '').split('/')[0]!.split(':');
      const host = Number(spec.length >= 2 ? spec[spec.length - 2] : spec[0]);
      if (Number.isInteger(host) && host > 0 && host < 65536) current.port = host;
    }
  }
  return out;
}

/** The processes of a Procfile: `name: command`. */
export function procfileServices(text: string): ServiceDef[] {
  const out: ServiceDef[] = [];
  for (const l of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9][A-Za-z0-9_-]*):\s*\S/.exec(l);
    if (m) out.push({ name: m[1]!, source: 'procfile' });
  }
  return out;
}

/** What a project folder declares, in the order Compose, Procfile; a list the person gave wins over both. */
export function discoverServices(dir: string, configured: string[] = []): ServiceDef[] {
  const named = configured.filter((n) => SAFE.test(n));
  if (named.length) return named.map((name) => ({ name, source: 'config' as const }));
  for (const f of COMPOSE_FILES) {
    const p = join(dir, f);
    if (existsSync(p)) { const found = composeServices(readFileSync(p, 'utf8')); if (found.length) return found; }
  }
  const proc = join(dir, 'Procfile');
  if (existsSync(proc)) return procfileServices(readFileSync(proc, 'utf8'));
  return [];
}
