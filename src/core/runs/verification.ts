/**
 * The verification state of one run: what its own checks say, said truthfully. A passing check never claims more
 * than the check covered, a check that did not run says why, and a run that is not finished is not verified.
 */
import { isFinal, type RunRecord } from './store.ts';

export type VerificationState = 'VERIFIED' | 'PARTIALLY VERIFIED' | 'UNVERIFIED' | 'FAILED' | 'BLOCKED';

export interface Verification {
  state: VerificationState;
  /** What the state rests on: never a claim about the product, only about the checks. */
  why: string;
}

export function verificationOf(r: RunRecord): Verification {
  if (r.state === 'BLOCKED') return { state: 'BLOCKED', why: 'the run was blocked before it finished' };
  const ran = r.tests.length;
  const failed = r.tests.filter((t) => !t.ok).length;
  if (ran === 0) {
    if (isFinal(r.state)) return { state: 'UNVERIFIED', why: `the run ended (${r.state.toLowerCase()}) without running a check` };
    return { state: 'UNVERIFIED', why: 'no check has run yet' };
  }
  if (failed > 0) return { state: 'FAILED', why: `${failed} of ${ran} check(s) failed` };
  if (r.state === 'COMPLETED') return { state: 'VERIFIED', why: `${ran} check(s) passed` };
  return { state: 'PARTIALLY VERIFIED', why: `${ran} check(s) passed; the run is ${r.state === 'CANCELLED' ? 'cancelled' : r.state === 'FAILED' ? 'failed after them' : `still ${r.state.toLowerCase()}`}` };
}

/** One line, for `runs show` and anywhere else that answers "is this verified". */
export function verificationLine(r: RunRecord): string {
  const v = verificationOf(r);
  return `verification: ${v.state} - ${v.why}; the checks cover what they ran, not everything`;
}
