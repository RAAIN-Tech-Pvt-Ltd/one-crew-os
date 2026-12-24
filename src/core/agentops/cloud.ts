/**
 * Continuing in a cloud session. What each provider offers differs and the flag names change between versions, so
 * onecrew does not call a cloud API: it prepares the state (a pushed branch and a handoff packet) and states the steps.
 * Every step that sends something out is the person's to run.
 */
import type { Provider } from '../capacity/accounts.ts';

export interface CloudSteps {
  provider: Provider;
  supported: 'manual-steps' | 'unsupported';
  steps: string[];
  caveat: string;
}

export function cloudSteps(provider: Provider, branch: string, packetFile: string): CloudSteps {
  const push = `git push -u origin ${branch}   (you run this; onecrew never pushes on its own)`;
  switch (provider) {
    case 'claude':
      return {
        provider, supported: 'manual-steps',
        steps: [push, `Start a Claude Code on the web session on the repository and branch ${branch}, and give it ${packetFile} as the first message.`, 'To continue locally later, pull the session with the CLI option the current help lists for pulling a web session (documented as --teleport; check `claude --help`) and pull the branch.'],
        caveat: 'A session moves from the web to the terminal, not the other way; the branch and the packet carry local work up. Flag names were not verified against your installed version.',
      };
    case 'codex':
      return { provider, supported: 'manual-steps', steps: [push, `Start a Codex cloud task on ${branch} with ${packetFile} as the prompt.`], caveat: 'Not verified against a live account.' };
    default:
      return { provider, supported: 'unsupported', steps: [push, `Give ${packetFile} to the next session by hand.`], caveat: 'No cloud session path is known for this provider.' };
  }
}
