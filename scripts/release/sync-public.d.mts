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
/** The files that hold something shaped like a key, by public path and kind. `read` gets the public path and the private one. */
export function secretsIn(files: Map<string, string>, read: (pub: string, src: string) => string | null): string[];
export function builtFiles(root?: string, m?: PublicManifest): Map<string, string>;
export function published(pub: string, src: string, root?: string, m?: PublicManifest): Buffer;
