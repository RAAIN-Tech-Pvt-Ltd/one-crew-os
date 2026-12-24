/**
 * The modules that ship inside onecrew. They follow the same contract as every other module, but they are part of the
 * product: free, always available, with no sign-in, license or download. Their ids are reserved, so no installed
 * package can take their place.
 */
import { fileURLToPath } from 'node:url';
import type { ModuleEntry } from './contract.ts';

export interface BuiltinModule {
  id: string;
  description: string;
  load(): Promise<ModuleEntry>;
}

export const BUILTIN_MODULES: readonly BuiltinModule[] = [
  { id: 'budget', description: 'Spending limits for agent work, with hard stops, forecasts and reports', load: () => import('../../modules/budget/index.ts') },
  { id: 'fleet', description: 'Several agents at once, each in its own git worktree and branch', load: () => import('../../modules/fleet/index.ts') },
  { id: 'founder', description: 'Finance model, data room readiness, investor and launch packs, playbooks', load: () => import('../../modules/founder/index.ts') },
  { id: 'integrations', description: 'Issues in from Linear and Jira, evidence out to GitHub pull requests and Slack', load: () => import('../../modules/integrations/index.ts') },
  { id: 'reports', description: 'A report of what was done and proven, as HTML or PDF, with optional share links', load: () => import('../../modules/reports/index.ts') },
  { id: 'sync', description: 'The work map, handoffs and settings of a repository, encrypted, across your machines', load: () => import('../../modules/sync/index.ts') },
  { id: 'verify', description: 'Gates, a guard against weakened tests, an evidence ledger and approval of the exact change', load: () => import('../../modules/verify/index.ts') },
];

export const isBuiltin = (id: string): boolean => BUILTIN_MODULES.some((m) => m.id === id);

/** The module's own folder, for its data files. */
export const builtinDir = (id: string): string => fileURLToPath(new URL(`../../modules/${id}/`, import.meta.url));
