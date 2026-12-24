/** The model a program is set to use, read from its own settings file. Only the model's name is taken from it. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PaneProvider } from './adapters.ts';

export function configuredModel(provider: PaneProvider, env: Record<string, string | undefined> = process.env, home: string = homedir()): string | undefined {
  const read = (file: string): string => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
  let found: unknown;
  if (provider === 'claude') {
    try { found = env.ANTHROPIC_MODEL ?? (JSON.parse(read(join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json'))) as { model?: unknown }).model; } catch { found = env.ANTHROPIC_MODEL; }
  } else if (provider === 'codex') {
    // The top-level key only: a table's own `model` belongs to a profile that may not be in use.
    found = /^model\s*=\s*"([^"]+)"/m.exec(read(join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')).split(/^\s*\[/m)[0]!)?.[1];
  }
  return typeof found === 'string' && /^[\w./:[\]-]{1,80}$/.test(found) ? found : undefined;
}
