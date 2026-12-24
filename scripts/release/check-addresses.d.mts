// Types of check-addresses.mjs, for the tests that import it.
export function installAddresses(readme: string, repo: string): string[];
export function missing(addresses: string[], get?: (url: string, init?: object) => Promise<{ status: number }>): Promise<{ url: string; status: number | string }[]>;
