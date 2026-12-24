// Types of sync-public.mjs, for the tests that import it.
export interface PublicManifest {
  publicRepo: string;
  publicBranch?: string;
  include: string[];
  exclude: string[];
  map?: Record<string, string>;
  built?: Record<string, string>;
  guides?: { from: string; to: string };
  filled?: string[];
  required?: string[];
  forbiddenContent?: { pattern: string; in: string[]; why: string }[];
}
export function plan(tracked: string[], m?: PublicManifest): Map<string, string>;
export function check(files: Map<string, string>, read: (src: string) => string | null, m?: PublicManifest): string[];
export function builtFiles(root?: string, m?: PublicManifest): Map<string, string>;
export function published(pub: string, src: string, root?: string, m?: PublicManifest): Buffer;
