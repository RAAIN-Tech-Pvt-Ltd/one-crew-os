/**
 * Editors type an environment's activation command into the terminal they opened, a moment after opening it. When
 * onecrew is already running there, that text arrives as the person's input: it is recognized and left alone.
 */
const ACTIVATE = [
  // A virtual environment's script, bare, quoted, sourced or called: Scripts\activate(.bat|.ps1), bin/activate(.fish|.csh|.nu).
  /^(?:(?:source|\.|&|call|overlay use)\s+)?\(?(?:&\s+)?["']?[^"';|]*[\\/](?:scripts|bin)[\\/]activate(?:\.(?:bat|ps1|fish|csh|nu|sh))?["']?\)?$/i,
  // conda, mamba and micromamba, by name or by path, and their shell hooks.
  /^(?:&\s+)?["']?(?:[^"';|]*[\\/])?(?:micro)?(?:conda|mamba)(?:\.exe|\.bat)?["']?\s+(?:activate|deactivate|shell[.\s])/i,
  /^(?:eval\s+["']?\$\(|source\s+<\().*(?:conda|mamba|direnv|pyenv|mise)\b/i,
  /^(?:pyenv\s+(?:activate|shell)|pipenv\s+shell|poetry\s+shell|workon)\b/i,
  // PowerShell lets the script run first, on the same line.
  /^(?:set-executionpolicy\b[^;]*;\s*)\(?\s*&\s+.*activate(?:\.ps1)?["']?\s*\)?$/i,
];

export const isActivation = (line: string): boolean => {
  const typed = line.trim();
  // `!` and `sh` are the person asking for exactly that command.
  return !/^(?:!|sh\s)/.test(typed) && ACTIVATE.some((p) => p.test(typed));
};

export const ACTIVATION_NOTE = 'Your editor typed an environment activation here; onecrew left it alone. Projects start with their own commands.';

/** VS Code may send Ctrl+C before what it types, which must not close a screen that has just opened. */
export const injectedInterrupt = (openedAt: number, env: NodeJS.ProcessEnv = process.env, now = Date.now()): boolean =>
  env.TERM_PROGRAM === 'vscode' && now - openedAt < 15_000;
