/**
 * How onecrew was installed, worked out from where its own code lives, and the one command that upgrades it that way.
 * A guess is never presented as fact: an unrecognized location says so.
 */
import { NPM_PACKAGE, SOURCE } from './npm-package.ts';

export type InstallMethod = 'git' | 'npm' | 'homebrew' | 'scoop' | 'winget' | 'apt' | 'bundle' | 'unknown';

export interface InstallInfo { method: InstallMethod; command: string; note?: string }

const script = (name: string): string => `${SOURCE.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/main/scripts/install/${name}`;
const norm = (p: string): string => p.replace(/\\/g, '/').toLowerCase();

/** `product` is the folder holding the running code; `hasGit` whether it is a git checkout. */
export function detectInstall(product: string, hasGit: boolean): InstallInfo {
  const p = norm(product);
  if (/\/(cellar|homebrew|linuxbrew)\//.test(p)) return { method: 'homebrew', command: 'brew update && brew upgrade onecrewos-cli' };
  if (/\/scoop\/(apps|persist)\//.test(p)) return { method: 'scoop', command: 'scoop update onecrewos-cli' };
  if (/\/(winget|windowsapps)\//.test(p)) return { method: 'winget', command: 'winget upgrade onecrew' };
  if (`${p}/`.includes(`/node_modules/${NPM_PACKAGE}/`)) return { method: 'npm', command: `npm install -g ${NPM_PACKAGE}@latest` };
  if (/^\/(usr\/lib|usr\/share|opt)\/onecrew(\/|$)/.test(p)) {
    return { method: 'apt', command: 'sudo apt install ./onecrewos-cli_<version>_<cpu>.deb', note: `It came from a .deb file. Download the newest one from ${SOURCE}/releases first.` };
  }
  // The download with its own Node.js: the install script keeps each version in a folder of its own.
  if (/\/bundle\/\d+\.\d+\.\d+[^/]*\/engine$/.test(p)) {
    const command = p.includes('/appdata/') || /^[a-z]:/.test(p) ? `$env:ONECREW_BUNDLE = '1'; irm ${script('install.ps1')} | iex` : `curl -fsSL ${script('install.sh')} | ONECREW_BUNDLE=1 sh`;
    return { method: 'bundle', command, note: 'This copy brings its own Node.js, and the install script moves it to a version.' };
  }
  if (hasGit) return { method: 'git', command: 'git pull --ff-only, then onecrew upgrade' };
  return { method: 'unknown', command: '', note: 'update it the way you installed it; this location is not one onecrew recognizes' };
}
