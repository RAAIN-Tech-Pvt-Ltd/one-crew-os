// Types of package-manifests.mjs, for the tests that import it.
export function homebrewFormula(o: { version: string; sha256: string }): string;
export function scoopManifest(o: { version: string; sha256: string }): string;
export const sha256Of: (bytes: Uint8Array | string) => string;
