// Types of install-smoke.mjs, for the tests that import it.
export interface Row { name: string; ok: boolean; problem?: string; out?: string }
export const COMMANDS: string[][];
export function platform(): string;
export function smoke(o: { from?: string; version: string; commands?: string[][]; scripts?: string; keep?: boolean }): Row[];
