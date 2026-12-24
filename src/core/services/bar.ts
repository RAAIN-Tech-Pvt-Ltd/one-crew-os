/** The service tabs and the status bar under them. The bar does not depend on which tab is open, so it stays when switching. */

export interface ServiceStatus {
  name: string;
  state: 'running' | 'stopped' | 'unknown';
  port?: number;
  /** From the probe of the port: reachable or not; absent when there is nothing to probe. */
  health?: 'up' | 'down';
  restarts?: number;
  lastError?: string;
}

/** `all  [api]  worker`, the open tab in brackets. */
export function tabsLine(names: readonly string[], active: string | undefined, width: number): string {
  const tabs = ['all', ...names].map((n) => (n === (active ?? 'all') ? `[${n}]` : n));
  return tabs.join('  ').slice(0, width);
}

const mark = (s: ServiceStatus): string => (s.state === 'running' ? (s.health === 'down' ? '!' : '+') : s.state === 'stopped' ? '-' : '?');

/** One row per service: state, port, health, restarts and the last error, cut to the width. */
export function barRows(services: readonly ServiceStatus[], width: number): string[] {
  return services.map((s) => `${mark(s)} ${s.name.padEnd(12)} ${s.state.padEnd(8)} ${s.port ? `:${s.port}` : '-'}  ${s.health ?? '-'}${s.restarts === undefined ? '' : `  restarts ${s.restarts}`}${s.lastError ? `  ${s.lastError}` : ''}`.slice(0, width));
}
