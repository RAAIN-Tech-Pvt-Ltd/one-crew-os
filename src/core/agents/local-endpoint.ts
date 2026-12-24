/**
 * Running an agent's own CLI against a model served on this machine.
 *
 * The launcher never guesses: a provider is supported only where its own documentation names a local endpoint, and
 * the matrix in `.docs/features/local-models.md` records what was read and when. A combination that is not supported
 * is refused with the reason instead of starting a session that would silently call the cloud.
 *
 * The session is built as arguments and an environment overlay. The overlay is handed to that one child process and
 * the parent environment is never written, so nothing has to be cleared afterwards. Sources read 2026-12-08:
 * Codex CLI's advanced configuration (`--oss --local-provider ollama`), OpenCode's CLI (`--model provider/model`),
 * Ollama's OpenAI compatibility (the `/v1` endpoint and the ignored `ollama` key).
 */
import { OLLAMA_DEFAULT_HOST, ollamaUrl } from './ollama.ts';

export interface LocalSupport {
  /** What the CLI is told, from its own documentation. */
  readonly how: string;
  /** The page those arguments were read from. */
  readonly source: string;
  /** The smallest context the agent needs to be useful; below it the person is warned, not stopped. */
  readonly minContextTokens: number;
  args: (model: string, host: string) => string[];
  env?: (model: string, host: string) => Record<string, string>;
}

export interface LocalRefusal {
  readonly why: string;
  readonly instead: string;
}

/**
 * The supported matrix. A CLI is present only when its own documentation names the switch or variable; everything
 * else is refused with what it speaks instead. Keys are provider ids from `src/agents/list.ts`.
 */
export const LOCAL_SUPPORT: Record<string, LocalSupport | LocalRefusal> = {
  codex: {
    how: 'Codex CLI runs against Ollama with --oss --local-provider ollama',
    source: 'https://learn.chatgpt.com/docs/config-advanced (OSS mode, local providers)',
    minContextTokens: 64_000,
    args: (model, host) => [
      '--oss',
      '--local-provider',
      'ollama',
      '--model',
      model,
      // The built-in ollama provider points at 127.0.0.1:11434; another host is named only when it differs.
      ...(ollamaUrl(host) === OLLAMA_DEFAULT_HOST ? [] : ['-c', `model_providers.ollama.base_url="${ollamaUrl(host)}/v1"`]),
    ],
    env: (_model, host) => ({ OLLAMA_HOST: ollamaUrl(host).replace(/^https?:\/\//, '') }),
  },
  opencode: {
    how: 'OpenCode names a provider and model with --model <provider>/<model> and finds Ollama on its own',
    source: 'https://opencode.ai/docs/cli/',
    minContextTokens: 32_000,
    args: (model) => ['--model', `ollama/${model}`],
    env: (_model, host) => ({ OLLAMA_HOST: ollamaUrl(host).replace(/^https?:\/\//, '') }),
  },
  claude: {
    why: 'Claude Code speaks the Anthropic API, and Ollama documents an OpenAI-compatible /v1 only',
    instead: 'Use Codex or OpenCode against the local server, or point Claude Code at a gateway that speaks the Anthropic API.',
  },
  gemini: {
    why: 'Gemini CLI speaks the Gemini API, and Ollama documents an OpenAI-compatible /v1 only',
    instead: 'Use Codex or OpenCode against the local server.',
  },
};

export type LocalPlan =
  | { ok: true; args: string[]; env: Record<string, string>; warnings: string[]; how: string; source: string }
  | { ok: false; why: string; instead: string };

/** Arguments a supported CLI gets, or the reason it cannot use a local endpoint. */
export function localPlan(toolId: string, model: string, host: string, contextTokens?: number | null): LocalPlan {
  const entry = LOCAL_SUPPORT[toolId];
  if (!entry) return { ok: false, why: `${toolId} has no documented local endpoint`, instead: 'Use Codex or OpenCode against the local server.' };
  if ('why' in entry) return { ok: false, why: entry.why, instead: entry.instead };
  const warnings: string[] = [];
  // Only a known window is judged: a guess would either hide a real problem or invent one.
  const window = contextTokens ?? knownContext(model);
  if (window !== null && window < entry.minContextTokens) {
    warnings.push(
      `${model} holds ${window.toLocaleString('en-US')} tokens of context and ${toolId} needs about ${entry.minContextTokens.toLocaleString('en-US')}; ` +
        `long files may be cut off. Raise it in the model (ollama create with PARAMETER num_ctx ${entry.minContextTokens}) or choose a larger model.`,
    );
  }
  return {
    ok: true,
    args: entry.args(model, host),
    // Built for this child only; the parent environment is never written, so nothing is left behind to clear.
    env: entry.env?.(model, host) ?? {},
    warnings,
    how: entry.how,
    source: entry.source,
  };
}

/**
 * Context windows published for common local families, in tokens. Only what a model's own page states; a name that
 * is not here is unknown, and unknown is never treated as small.
 */
const CONTEXT_WINDOWS: Record<string, number> = {
  'llama3.2': 131_072,
  'llama3.1': 131_072,
  'llama3': 8_192,
  'qwen2.5-coder': 32_768,
  'qwen2.5': 32_768,
  'qwen3-coder': 262_144,
  'qwen3': 40_960,
  'gpt-oss': 131_072,
  'deepseek-coder-v2': 163_840,
  'deepseek-r1': 163_840,
  'codellama': 16_384,
  'mistral': 32_768,
  'gemma3': 131_072,
  'gemma2': 8_192,
  'phi4': 16_384,
};

/** The published window for a model name such as `qwen2.5-coder:7b`, or null when the name is not known. */
export function knownContext(model: string): number | null {
  const family = model.toLowerCase().split(':')[0]!.trim();
  if (CONTEXT_WINDOWS[family] !== undefined) return CONTEXT_WINDOWS[family]!;
  // A tag may name a size on the family (`llama3.2:3b`); the family is what carries the window.
  const longest = Object.keys(CONTEXT_WINDOWS).filter((k) => family.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return longest ? CONTEXT_WINDOWS[longest]! : null;
}

/** The line the CLI prints before starting a local session, so the person knows where the model comes from. */
export function localNote(toolId: string, model: string, host: string): string {
  return `${toolId} will use ${model} from the Ollama server on ${ollamaUrl(host)}. No account and no key; this session only.`;
}
