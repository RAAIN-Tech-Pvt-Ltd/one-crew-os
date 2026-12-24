/**
 * How much an unattended agent decides for itself. The risk tier of each request comes from the one risk authority
 * (`src/risk.ts`, protected paths); this only says what a job's level does with it:
 *
 *   ask         every change waits for a person; only reads go through
 *   guarded     reads and ordinary changes go through; a high-risk step waits for a person
 *   autonomous  reads and ordinary changes go through; a high-risk step is refused and logged
 *
 * `autoApprove` lets one job also pass its high-risk steps. It is off by default, set per job, and every such
 * approval is written to the run's record and its summary. A step that waits is refused when nobody answers in time.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PaneStore } from '../agentpane/sessions.ts';

export const AUTONOMY = ['ask', 'guarded', 'autonomous'] as const;
export type Autonomy = (typeof AUTONOMY)[number];
export const DEFAULT_AUTONOMY: Autonomy = 'guarded';
export const DEFAULT_APPROVAL_WAIT_MINUTES = 30;

export type Tier = 'low' | 'medium' | 'high';
export type Verdict = 'allow' | 'ask' | 'refuse';

export interface Policy { autonomy: Autonomy; autoApprove: boolean; waitMinutes: number; /** A stage that only reads (plan, review): any change is refused, whatever the level. */ readOnly?: boolean }

export function decide(p: Pick<Policy, 'autonomy' | 'autoApprove' | 'readOnly'>, tier: Tier): Verdict {
  if (tier === 'low') return 'allow';
  if (p.readOnly) return 'refuse';
  if (tier === 'high') return p.autoApprove ? 'allow' : p.autonomy === 'autonomous' ? 'refuse' : 'ask';
  return p.autonomy === 'ask' ? 'ask' : 'allow';
}

const policyFile = (store: PaneStore, id: string): string => join(store.dir, `${id}.policy.json`);

export function writePolicy(store: PaneStore, id: string, p: Policy): void {
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(policyFile(store, id), JSON.stringify(p), { mode: 0o600 });
}

export const clearPolicy = (store: PaneStore, id: string): void => rmSync(policyFile(store, id), { force: true });

/** The policy of an unattended session, or undefined for a session a person is sitting in. */
export function readPolicy(store: PaneStore, id: string): Policy | undefined {
  if (!existsSync(policyFile(store, id))) return undefined;
  const p = JSON.parse(readFileSync(policyFile(store, id), 'utf8')) as Policy;
  if (!(AUTONOMY as readonly string[]).includes(p.autonomy)) throw new Error(`the policy of ${id} names an unknown autonomy level: ${String(p.autonomy)}`);
  return p;
}
