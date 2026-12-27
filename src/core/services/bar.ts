/** The status bar of a project's services. It does not depend on which service is open, so it stays when switching. */

export interface ServiceStatus {
  name: string;
  state: 'running' | 'stopped' | 'unknown';
  port?: number;
  /** From the probe of the port: reachable or not; absent when there is nothing to probe. */
  health?: 'up' | 'down';
  restarts?: number;
  lastError?: string;
}

const mark = (s: ServiceStatus): string => (s.state === 'running' ? (s.health === 'down' ? '!' : '+') : s.state === 'stopped' ? '-' : '?');

/** One row per service: state, port, health, restarts and the last error, cut to the width. */
export function barRows(services: readonly ServiceStatus[], width: number): string[] {
  return services.map((s) => `${mark(s)} ${s.name.padEnd(12)} ${s.state.padEnd(8)} ${s.port ? `:${s.port}` : '-'}  ${s.health ?? '-'}${s.restarts === undefined ? '' : `  restarts ${s.restarts}`}${s.lastError ? `  ${s.lastError}` : ''}`.slice(0, width));
}
