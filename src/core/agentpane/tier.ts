/**
 * The risk tier of one request to use a tool. A shell command is judged by the same rules as every other gate
 * (`src/risk.ts`), and a file change by the protected paths of the standards kit, so there is one authority.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { assessCommand, type Assessment } from '../risk.ts';
import { test as protectedBy } from '../standards/governance.ts';

const READ = /^(read|grep|glob|ls|notebookread|websearch|webfetch|search|find|list|view|todowrite|task)/i;
const WRITE = /^(edit|write|multiedit|notebookedit|apply_patch|patch|create|replace)/i;
const SHELL = /^(bash|shell|exec|run|command|powershell)/i;

/** What the person is asked: the tier with its reasons, what is affected, whether it can be undone, and what to do instead. */
export function assessRequest(root: string, tool: string, input: Record<string, unknown>): Assessment {
  if (SHELL.test(tool)) return assessCommand(String(input.command ?? ''));
  if (WRITE.test(tool)) {
    const file = String(input.file_path ?? input.path ?? '');
    if (!file) return { tier: 'medium', what: 'Changes a file', reasons: ['the file is not named in the request'], reversible: 'unknown', affected: [], alternatives: [] };
    const rel = (isAbsolute(file) ? relative(root, resolve(file)) : file).split(sep).join('/');
    const outside = rel.startsWith('..');
    const rules = outside ? [] : protectedBy(root, rel);
    if (outside) return { tier: 'high', what: 'Changes a file outside the workspace', reasons: [`${file} is not inside ${root}`], reversible: 'unknown', affected: [file], alternatives: ['Keep the change inside the workspace.'] };
    if (rules.length) return { tier: 'high', what: 'Changes a protected file', reasons: rules.map((r) => `${rel}: ${r.why ?? 'protected'}`), reversible: 'unknown', affected: [rel], alternatives: rules.flatMap((r) => (r.instead ? [r.instead] : [])) };
    return { tier: 'medium', what: 'Changes a file', reasons: ['it modifies source'], reversible: 'yes', affected: [rel], alternatives: ['Review the diff before keeping it.'] };
  }
  if (READ.test(tool)) return { tier: 'low', what: 'Reads or searches', reasons: ['it changes nothing'], reversible: 'yes', affected: [], alternatives: [] };
  return { tier: 'medium', what: 'Uses a tool onecrew does not recognize', reasons: [`${tool} is treated as a change`], reversible: 'unknown', affected: [], alternatives: [] };
}
