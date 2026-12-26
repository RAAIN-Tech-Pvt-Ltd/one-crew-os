// Types of build-bundle.mjs, for the tests that import it.
export const PLATFORMS: string[];
export function debPackage(o: { version: string; cpu: string; entries: { path: string; data: Uint8Array | string; mode?: number }[]; brand: { sentence: string; home: string; company: string } }): Uint8Array;
