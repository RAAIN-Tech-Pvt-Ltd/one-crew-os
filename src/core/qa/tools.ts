/**
 * The programs a run drives a screen with. onecrew does not carry them: `onecrew qa setup` installs the versions this one
 * was tested with into onecrew's own folder, after a person said yes, and a run names what is missing.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { findBrowser } from '../browser.ts';
import { dataHome } from '../paths.ts';

export const WEB_TOOLS = { '@playwright/mcp': '0.0.88', '@playwright/test': '1.66.1' } as const;
const folder = (home?: string): string => join(home ?? dataHome(), 'qa-tools');
/** The program file of one of them, installed by `qa setup`, by the project itself, or named in the environment. */
export function webTool(name: keyof typeof WEB_TOOLS, root: string, home?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return [env.ONECREW_QA_TOOLS, folder(home), root].filter((d): d is string => !!d).map((d) => join(d, 'node_modules', ...name.split('/'), 'cli.js')).find((f) => existsSync(f));
}

export interface Missing { what: string; how: string }
export function missingForWeb(root: string, home?: string, env: NodeJS.ProcessEnv = process.env): Missing[] {
  return [
    ...(findBrowser(env) ? [] : [{ what: 'Chrome, Chromium or Edge', how: 'install one, or point ONECREW_BROWSER at its executable' }]),
    ...(webTool('@playwright/mcp', root, home, env) ? [] : [{ what: 'Playwright MCP', how: 'onecrew qa setup' }]),
  ];
}
export const missingText = (m: readonly Missing[]): string => `it needs ${m.map((x) => `${x.what} (${x.how})`).join(' and ')}`;

/** Installs them with npm, without letting a package run a script of its own. */
export async function installWebTools(home?: string): Promise<string> {
  const dir = folder(home);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  const names = Object.entries(WEB_TOOLS).map(([n, v]) => `${n}@${v}`);
  const windows = process.platform === 'win32';
  await promisify(execFile)(windows ? 'npm.cmd' : 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', ...names], { cwd: dir, timeout: 5 * 60_000, windowsHide: true, shell: windows });
  return dir;
}
