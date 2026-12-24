/**
 * How onecrew was installed, worked out from where its own code lives, and the one command that upgrades it that way.
 * A guess is never presented as fact: an unrecognized location says so.
 */
import { NPM_PACKAGE } from './npm-package.ts';

export type InstallMethod = 'git' | 'npm' | 'homebrew' | 'scoop' | 'winget' | 'apt' | 'unknown';

export interface InstallInfo { method: InstallMethod; command: string; note?: string }

const norm = (p: string): string => p.replace(/\\/g, '/').toLowerCase();

/** `product` is the folder holding the running code; `hasGit` whether it is a git checkout. */
export function detectInstall(product: string, hasGit: boolean): InstallInfo {
  const p = norm(product);
  if (/\/(cellar|homebrew|linuxbrew)\//.test(p)) return { method: 'homebrew', command: 'brew update && brew upgrade onecrew' };
  if (/\/scoop\/(apps|persist)\//.test(p)) return { method: 'scoop', command: 'scoop update onecrew' };
  if (/\/(winget|windowsapps)\//.test(p)) return { method: 'winget', command: 'winget upgrade onecrew' };
  if (`${p}/`.includes(`/node_modules/${NPM_PACKAGE}/`)) return { method: 'npm', command: `npm install -g ${NPM_PACKAGE}@latest` };
  if (/^\/(usr\/lib|usr\/share|opt)\/onecrew(\/|$)/.test(p)) return { method: 'apt', command: 'sudo apt-get update && sudo apt-get install --only-upgrade onecrew' };
  if (hasGit) return { method: 'git', command: 'git pull --ff-only, then onecrew upgrade' };
  return { method: 'unknown', command: '', note: 'update it the way you installed it; this location is not one onecrew recognizes' };
}
