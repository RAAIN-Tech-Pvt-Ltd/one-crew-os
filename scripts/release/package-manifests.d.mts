// Types of package-manifests.mjs, for the tests that import it.
export function download(sums: string, version: string, platform: string): { url: string; sha256: string };
export function homebrewFormula(version: string, sums: string): string;
export function scoopManifest(version: string, sums: string): string;
