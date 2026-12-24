/**
 * A program cannot set its terminal's tab icon: the terminal takes it from the profile that opened the tab. This adds
 * a Windows Terminal profile named for the product, with its logo, in the folder Windows Terminal reads such
 * additions from. Nothing of the person's own settings is changed, and deleting the folder removes it.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function terminalProfile(args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, root: string = process.cwd()): string[] {
  if (platform !== 'win32') return ['terminal-profile adds a Windows Terminal profile; on this system set the tab icon in your terminal\'s own profile settings.'];
  if (!env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is not set, so the Windows Terminal folder cannot be found and no profile was added. Run it again from a normal Windows sign-in, where LOCALAPPDATA is set');
  const dir = join(env.LOCALAPPDATA, 'Microsoft', 'Windows Terminal', 'Fragments', 'OneCrewOS');
  if (args.includes('remove')) {
    rmSync(dir, { recursive: true, force: true });
    return ['removed the OneCrew OS profile. Restart Windows Terminal to see it gone.'];
  }
  const icon = fileURLToPath(new URL('../../brand-icon.png', import.meta.url));
  if (!existsSync(icon)) throw new Error(`the logo file is missing (${icon}), so no profile was added. Installing OneCrew OS again puts it back`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'onecrew.json'), JSON.stringify({ profiles: [{ name: 'OneCrew OS', commandline: 'cmd.exe /k onecrew', icon, tabTitle: 'OneCrew OS', suppressApplicationTitle: false, startingDirectory: root }] }, null, 2));
  return ['added the OneCrew OS profile with its logo.', 'Restart Windows Terminal, then open it from the new tab menu. Remove it with: onecrew terminal-profile remove'];
}
