// Types of build-packages.mjs, for the tests that import it.
export function dataFiles(): string[];
export function npmManifest(): { name: string; version: string; optionalDependencies: Record<string, string> };
