// Types of publish-release.mjs, for the tests that import it.
export const ASSETS: string[];
export function releaseFiles(sums: string, version: string, platforms?: string[]): string[];
export function releaseBody(section: string, version: string, repo: string): string;
export function stage(version: string): '--prerelease' | '--latest';
