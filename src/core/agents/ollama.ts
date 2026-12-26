/**
 * Ollama as onecrew sees it: a model server on this machine. No account and no key: the server binds 127.0.0.1:11434
 * by default, `OLLAMA_HOST` names another bind (a bare `host:port` is allowed), `GET /api/tags` lists what it holds and
 * `POST /api/pull` with `stream: false` pulls a model in one answer. Sources, read 2026-12-08: Ollama's API and local
 * FAQ (docs.ollama.com/api.md, docs.ollama.com/faq.md). Installing Ollama itself is out of scope: the download page is
 * named wherever the command is missing.
 */
import { loadOptions } from '../standards/options.ts';

export const OLLAMA_DEFAULT_HOST = 'http://127.0.0.1:11434';
export const OLLAMA_DOCS = 'https://docs.ollama.com/';
export const OLLAMA_INSTALL = 'https://ollama.com/download';

export interface OllamaModel {
  name: string;
  /** As the server reports it, for example `8B`. Null when it says nothing. */
  parameterSize: string | null;
}

export interface OllamaState {
  host: string;
  models: OllamaModel[];
}

/** A host as a URL: `OLLAMA_HOST` and the project setting may be given bare (`127.0.0.1:11434`). */
export function ollamaUrl(host: string): string {
  const t = host.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`;
}

/**
 * The host to ask. The project's `ollama.host` setting comes first, then `OLLAMA_HOST`, then the documented
 * default. `root` is the workspace root; null when there is no workspace (the setting lives in `.onecrew/`).
 */
export function ollamaHost(env: NodeJS.ProcessEnv = process.env, root: string | null = null): string {
  const project = root ? (loadOptions(root) as { ollama?: { host?: string } } | null)?.ollama?.host : undefined;
  if (project && project.trim()) return ollamaUrl(project);
  if (env.OLLAMA_HOST && env.OLLAMA_HOST.trim()) return ollamaUrl(env.OLLAMA_HOST);
  return OLLAMA_DEFAULT_HOST;
}

/** The model the project points at, for routing when it arrives. Null when the project says nothing. */
export function ollamaModel(root: string | null): string | null {
  return root ? ((loadOptions(root) as { ollama?: { model?: string } } | null)?.ollama?.model ?? null) : null;
}

/**
 * Reads `GET /api/tags`. Null when nothing answers or it holds nothing: an absent server is a state to name, not a
 * failure to hide. Looking records nothing.
 */
export async function ollamaState(fetcher: typeof fetch = fetch, host = OLLAMA_DEFAULT_HOST): Promise<OllamaState | null> {
  try {
    const res = await fetcher(new URL('/api/tags', ollamaUrl(host)), { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: { name?: string; details?: { parameter_size?: string } }[] };
    const models = (body.models ?? [])
      .map((m) => ({ name: (m.name ?? '').trim(), parameterSize: m.details?.parameter_size ?? null }))
      .filter((m) => m.name);
    return models.length ? { host: ollamaUrl(host), models } : null;
  } catch {
    return null;
  }
}

/**
 * Pulls a model with the documented one-answer form (`stream: false`). Pulls take as long as the model is big, so the
 * wait is long; the failure names the host and the command that fixes it, and the caller exits non-zero.
 */
export async function ollamaPull(model: string, fetcher: typeof fetch = fetch, host = OLLAMA_DEFAULT_HOST): Promise<string> {
  const url = new URL('/api/pull', ollamaUrl(host));
  let res: Response;
  try {
    res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: false }), signal: AbortSignal.timeout(600_000) });
  } catch {
    throw new Error(`the Ollama server on ${ollamaUrl(host)} did not answer. Start it (ollama serve, or open the Ollama app) and pull again: onecrew agent ollama pull ${model}`);
  }
  if (!res.ok) throw new Error(`Ollama on ${ollamaUrl(host)} answered ${res.status} pulling ${model}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
  const body = (await res.json().catch(() => ({}))) as { status?: string };
  return body.status ?? 'done';
}

/** The one line every surface shares: what the server holds, or why nothing is shown. */
export function ollamaLine(local: OllamaState | null, host: string): string {
  return local
    ? `running on ${local.host}: ${local.models.map((m) => (m.parameterSize ? `${m.name} (${m.parameterSize})` : m.name)).join(', ')}`
    : `not running (looked for it on ${ollamaUrl(host)}; start it: ollama serve, or open the Ollama app)`;
}

/** Where the per-project settings live, for the help that says so. */
export const OLLAMA_SETTINGS = `the endpoint and model per project: onecrew config set ollama.host <host> and onecrew config set ollama.model <name> (OLLAMA_HOST is honored too; the default is ${OLLAMA_DEFAULT_HOST})`;
