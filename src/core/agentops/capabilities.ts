/**
 * What onecrew can do with each provider's agent, stated per operation instead of assumed equal.
 *
 *  - confirmed: onecrew does it, and `source` names the test or file that proves it.
 *  - advisory: onecrew attempts it, but nothing proves the provider honors it; the note says why. A caller warns.
 *  - unsupported: onecrew does not do it with this provider; the note says why. A caller says so and stops.
 *
 * An entry is never `confirmed` on a documentation reading alone: it needs a test.
 */
import type { Provider } from '../capacity/accounts.ts';

export const CAPABILITY_NAMES = ['resume', 'cancel', 'liveMessages', 'usage', 'subagents', 'pause', 'redirect', 'configHome', 'modelSwitch'] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];
export type CapabilityState = 'confirmed' | 'advisory' | 'unsupported';

export interface CapabilityEntry {
  state: CapabilityState;
  /** What a person needs to know: the proof for confirmed, the doubt for advisory, the reason for unsupported. */
  note: string;
  /** A repository path (a test or the code) that proves a confirmed entry. Required for `confirmed`. */
  source?: string;
}

export type Capabilities = Record<CapabilityName, CapabilityEntry>;

export const DESCRIPTIONS: Record<CapabilityName, string> = {
  resume: 'continue an earlier session by its id',
  cancel: 'stop a run that is going',
  liveMessages: 'send a message into a run that is going',
  usage: 'read tokens and cost from the run',
  subagents: 'show the sub-agents a run starts',
  pause: 'pause a run and continue it later',
  redirect: 'change what a running agent is doing',
  configHome: 'run under another sign-in folder of the same provider',
  modelSwitch: 'carry a conversation on with another model',
};

const none = (note: string): CapabilityEntry => ({ state: 'unsupported', note });
const NO_LIVE = 'the prompt goes in once on standard input; there is no channel into a turn that has started';
const NO_PAUSE = 'no pause is implemented for any provider';
const NO_REDIRECT = 'a turn cannot be changed once started; cancel it and start another';
const CANCEL: CapabilityEntry = { state: 'advisory', note: 'the process is ended; the provider is not asked to stop cleanly, and only ACP agents are (test/acp.test.ts)' };

/** Read from what each program sent to a stand-in for its service: the second turn named the new model and held the first turn. */
const SWITCHES = (command: string): CapabilityEntry => ({ state: 'confirmed', note: `${command}, checked 2026-12-23`, source: 'scripts/agents/model-switch.mjs' });

export const CAPABILITIES: Record<Provider, Capabilities> = {
  claude: {
    resume: { state: 'confirmed', note: '--resume <id>, checked against its documentation', source: 'test/agentops.test.ts' },
    cancel: CANCEL,
    liveMessages: none(NO_LIVE),
    usage: { state: 'confirmed', note: 'tokens and cost are read from the json result', source: 'test/agentops.test.ts' },
    subagents: { state: 'confirmed', note: 'sub-agent steps are marked in the stream and listed in the pane', source: 'test/agentpane.test.ts' },
    pause: none(NO_PAUSE),
    redirect: none(NO_REDIRECT),
    configHome: { state: 'confirmed', note: 'CLAUDE_CONFIG_DIR is set for the account', source: 'test/capacity.test.ts' },
    modelSwitch: SWITCHES('claude -p --resume <id> --model <name>, Claude Code 2.1.357'),
  },
  codex: {
    resume: { state: 'confirmed', note: 'exec resume <id>, checked against codex-cli 0.179.0 help', source: 'test/provider-flags.test.ts' },
    cancel: CANCEL,
    liveMessages: none(NO_LIVE),
    usage: none('onecrew does not read usage from its output'),
    subagents: none('onecrew does not recognize sub-agent steps in its output'),
    pause: none(NO_PAUSE),
    redirect: none(NO_REDIRECT),
    configHome: { state: 'confirmed', note: 'CODEX_HOME is set for the account', source: 'test/capacity.test.ts' },
    modelSwitch: SWITCHES('codex exec resume <id> --model <name>, codex-cli 0.180.0'),
  },
  gemini: {
    resume: { state: 'confirmed', note: '--resume <id>, checked against gemini 0.74.1 help', source: 'test/provider-flags.test.ts' },
    cancel: CANCEL,
    liveMessages: none(NO_LIVE),
    usage: none('onecrew does not read usage from its output'),
    subagents: none('onecrew does not recognize sub-agent steps in its output'),
    pause: none(NO_PAUSE),
    redirect: none(NO_REDIRECT),
    configHome: { state: 'confirmed', note: 'GEMINI_CLI_HOME is set for the account', source: 'test/multi-accounts.test.ts' },
    modelSwitch: SWITCHES('gemini --resume <id> --model <name>, gemini 0.74.1'),
  },
  opencode: {
    resume: { state: 'confirmed', note: 'run --session <id> in the pane', source: 'test/multi-accounts.test.ts' },
    cancel: CANCEL,
    liveMessages: none(NO_LIVE),
    usage: { state: 'confirmed', note: 'tokens and cost are read from its step results in the pane', source: 'test/multi-accounts.test.ts' },
    subagents: none('onecrew does not recognize sub-agent steps in its output'),
    pause: none(NO_PAUSE),
    redirect: none(NO_REDIRECT),
    configHome: { state: 'confirmed', note: 'XDG_DATA_HOME and XDG_STATE_HOME are set for the account', source: 'test/multi-accounts.test.ts' },
    modelSwitch: SWITCHES('opencode run --session <id> --model <name>, opencode 1.19.6'),
  },
  other: Object.fromEntries(CAPABILITY_NAMES.map((n) => [n, none('onecrew has no runner for this provider')])) as Capabilities,
};

export interface CapabilityRow { provider: Provider; capability: CapabilityName; state: CapabilityState; note: string; source?: string }

/** One row per provider and operation, in a fixed order, from this table or a replacement (a test supplies a fake provider). */
export function capabilityRows(providers: Provider[], table: Record<Provider, Capabilities> = CAPABILITIES): CapabilityRow[] {
  return providers.flatMap((provider) => CAPABILITY_NAMES.map((capability) => {
    const e = table[provider][capability];
    return { provider, capability, state: e.state, note: e.note, ...(e.source ? { source: e.source } : {}) };
  }));
}

/** The sentence for an operation that cannot be done as asked, or null when it is confirmed. Advisory gives a warning to show. */
export function capabilityProblem(provider: Provider, name: CapabilityName, table: Record<Provider, Capabilities> = CAPABILITIES): { fatal: boolean; text: string } | null {
  const e = table[provider][name];
  if (e.state === 'confirmed') return null;
  return e.state === 'unsupported'
    ? { fatal: true, text: `${provider} cannot ${DESCRIPTIONS[name]}: ${e.note}` }
    : { fatal: false, text: `${provider}: ${DESCRIPTIONS[name]} is advisory: ${e.note}` };
}
