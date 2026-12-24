/**
 * Shell completion for the program. The script is printed, never installed: the person adds it to their
 * own shell profile.
 */
export const SHELLS = ['bash', 'zsh', 'powershell'] as const;
export const NAMES = ['onecrew'] as const;

export function completionScript(shell: string, verbs: readonly string[]): string {
  const words = [...new Set(verbs)].filter((v) => /^[a-z]/.test(v)).sort();
  if (shell === 'bash') {
    return [`_onecrew() { [ "$COMP_CWORD" -eq 1 ] && COMPREPLY=($(compgen -W "${words.join(' ')}" -- "\${COMP_WORDS[1]}")); }`, `complete -o default -F _onecrew ${NAMES.join(' ')}`].join('\n');
  }
  if (shell === 'zsh') {
    return [`_onecrew() { if (( CURRENT == 2 )); then compadd -- ${words.join(' ')}; else _files; fi }`, `compdef _onecrew ${NAMES.join(' ')}`].join('\n');
  }
  if (shell === 'powershell') {
    return [
      `Register-ArgumentCompleter -Native -CommandName ${NAMES.join(', ')} -ScriptBlock {`,
      '  param($word, $ast, $cursor)',
      '  if ($ast.CommandElements.Count -gt 2 -or ($ast.CommandElements.Count -eq 2 -and -not $word)) { return }',
      `  '${words.join("', '")}' | Where-Object { $_ -like "$word*" }`,
      '}',
    ].join('\n');
  }
  throw new Error(`usage: onecrew completion ${SHELLS.join('|')}. Completion is written for these shells only, e.g. onecrew completion ${SHELLS[0]}`);
}
