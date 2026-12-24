/**
 * What an open project's panel shows when the project declares services: the tab line, the status bar and the
 * lines of the open tab. The bar lists every service whichever tab is open, so it stays when switching.
 */
import type { ServiceDef } from './discover.ts';
import { barRows, tabsLine, type ServiceStatus } from './bar.ts';
import { linesOf } from './streams.ts';

export interface ServicePanel {
  tabs: string;
  bar: string[];
  lines: string[];
  /** The tab that is open: a service name, or undefined for all. */
  active: string | undefined;
}

/**
 * `running` is the state of the project's process: a service has no process of its own, so it is up while the
 * project runs. `probe` is the answer of the port probe, by port.
 */
export function servicePanel(defs: readonly ServiceDef[], running: boolean, probe: (port: number) => boolean | undefined, lines: readonly string[], want: string | undefined, width: number, lastError?: string): ServicePanel | undefined {
  if (!defs.length) return undefined;
  const names = defs.map((d) => d.name);
  const active = want && names.includes(want) ? want : undefined;
  const status: ServiceStatus[] = defs.map((d) => {
    const seen = d.port === undefined ? undefined : probe(d.port);
    return { name: d.name, state: running ? 'running' : 'stopped', port: d.port, health: running && seen !== undefined ? (seen ? 'up' : 'down') : undefined, lastError };
  });
  return { tabs: tabsLine(names, active, width), bar: barRows(status, width), lines: linesOf(lines, active, names), active };
}

/** The tab under column `x` of the tab line (0 is its first character), `''` for all, or undefined between tabs. */
export function tabAt(names: readonly string[], active: string | undefined, x: number): string | undefined {
  let at = 0;
  for (const n of ['all', ...names]) {
    const len = (n === (active ?? 'all') ? n.length + 2 : n.length);
    if (x >= at && x < at + len) return n === 'all' ? '' : n;
    at += len + 2;
  }
  return undefined;
}
