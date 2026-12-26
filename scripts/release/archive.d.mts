// Types of archive.mjs, for the tests that import it.
export function tarGz(entries: { path: string; data?: Uint8Array | string; mode?: number; link?: string; dir?: boolean }[], mtime?: number): Uint8Array;
export function ar(files: [string, Uint8Array][], mtime?: number): Uint8Array;
