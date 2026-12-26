// Types of web-shots.mjs, for the tests that import it.
export const PAGES: string[];
export const SIZES: Record<string, [number, number]>;
export function pageProblems(page: { text: string; errors: string[]; over?: number; covered?: string[] }): string[];
