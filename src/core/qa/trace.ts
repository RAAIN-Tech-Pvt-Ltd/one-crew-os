/** Opens a web case's trace in Playwright's viewer, a window of its own on this computer: for `qa trace` and the QA page. */
import { spawn } from 'node:child_process';
import { QaRuns } from './runs.ts';
import { webTool } from './tools.ts';

export function openTrace(root: string, runId: string, caseId: string, o: { home?: string; env?: NodeJS.ProcessEnv; open?: (cmd: string, args: string[]) => void }): void {
  const runs = new QaRuns(root, o.home), run = runs.get(runId);
  const trace = run.cases.find((c) => c.id === caseId)?.evidence.find((e) => e.file.endsWith('.trace'));
  if (!trace) throw new Error(`${run.id} has no trace of ${caseId || 'that case'}`);
  const cli = webTool('@playwright/test', root, o.home, o.env);
  if (!cli) throw new Error('the viewer comes with Playwright: onecrew qa setup');
  (o.open ?? ((cmd, args) => { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); }))(process.execPath, [cli, 'show-trace', runs.folder(run.id, trace.file)]);
}
