/**
 * What an open project's panel shows when the project declares services: the status bar and the lines of the
 * open one. The bar lists every service whichever is open, so it stays when switching.
 */
import type { ServiceDef } from './discover.ts';
import { barRows, type ServiceStatus } from './bar.ts';
import { linesOf } from './streams.ts';

export interface ServicePanel {
  bar: string[];
  lines: string[];
  /** The one that is open: a service name, or undefined for all. */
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
  return { bar: barRows(status, width), lines: linesOf(lines, active, names), active };
}
