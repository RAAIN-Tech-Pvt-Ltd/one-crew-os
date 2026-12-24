/**
 * Checks that an installed provider CLI still accepts the options onecrew relies on. It reads `--help` and looks for each
 * required option; a missing binary is reported as not installed, never as a pass.
 */
import type { Provider } from '../capacity/accounts.ts';
import { PROVIDER_BIN } from './providers.ts';
import type { Spawner } from './providers.ts';
import { nodeSpawner } from './providers.ts';

export const REQUIRED: Record<Provider, string[]> = {
  claude: ['-p', '--output-format', '--resume', '--model'],
  codex: ['exec', 'resume', '--model', '--sandbox'],
  gemini: ['-p', '--model', '--resume', '--output-format', '--approval-mode'],
  opencode: [],
  other: [],
};

/**
 * The CLI version each provider's recorded arguments were last checked against. A provider with no entry has no
 * pinned version: only its options are checked, the version is reported but not compared, and the report says ok.
 */
export const PINNED_VERSIONS: Partial<Record<Provider, string>> = {};

export interface DriftReport {
  provider: Provider;
  status: 'ok' | 'missing-options' | 'version-drift' | 'not-installed' | 'unchecked';
  missing: string[];
  version?: string;
  /** The pinned version the installed one no longer matches, with the provider named in `message`. */
  pinned?: string;
  message?: string;
}

export async function checkProvider(provider: Provider, spawner: Spawner = nodeSpawner, pinned: string | undefined = PINNED_VERSIONS[provider]): Promise<DriftReport> {
  const bin = PROVIDER_BIN[provider];
  if (!bin) return { provider, status: 'unchecked', missing: [] };
  const run = (args: string[]) => spawner(bin, args, { cwd: process.cwd(), env: process.env as Record<string, string>, input: '', timeoutMs: 20_000 });
  const help = await run(['--help']);
  // A missing command is reported by the spawner itself as exit 127 (spawn ENOENT). The shell wording is kept for a
  // caller whose spawner still starts commands through cmd.exe, where a missing command exits 1 instead.
  const unknownToShell = help.code !== 0 && /is not recognized as an internal or external command/i.test(help.stderr);
  if (help.code === 127 || unknownToShell || (help.code !== 0 && !help.stdout && !help.stderr)) return { provider, status: 'not-installed', missing: [] };
  // A CLI that starts but prints nothing it can read (a broken or incompatible binary) says nothing about its options:
  // report that nothing was checked instead of claiming the options are gone.
  if (help.code !== 0 && !help.stdout) {
    const said = help.stderr.trim().split('\n')[0]?.slice(0, 200) ?? '';
    return { provider, status: 'unchecked', missing: [], message: `${provider} did not answer --help (exit ${help.code})${said ? `: ${said}` : ''}, so its options were not checked` };
  }
  const text = `${help.stdout}\n${help.stderr}`;
  const missing = REQUIRED[provider].filter((o) => !new RegExp(`(^|[\\s,\\[<|])${o.replace(/[-]/g, '\\-')}(?=[\\s,=\\]>|]|$)`, 'm').test(text));
  const v = await run(['--version']);
  const version = v.code === 0 ? v.stdout.trim().split('\n')[0] : undefined;
  if (missing.length) return { provider, status: 'missing-options', missing, version };
  // The arguments were recorded against the pinned version; a different one may have changed them even if the options still show.
  if (pinned && !(version ?? '').includes(pinned)) {
    return { provider, status: 'version-drift', missing: [], version, pinned, message: `${provider} is ${version ?? 'of unknown version'}, but its recorded arguments were checked against ${pinned}: check them again and update PINNED_VERSIONS` };
  }
  return { provider, status: 'ok', missing: [], version, ...(pinned ? { pinned } : {}) };
}
