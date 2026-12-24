/**
 * Opens a project's folder in the file manager, a code editor or a new terminal. Each is a program and its arguments,
 * started without a shell, so a folder name cannot be read as a command. On Windows the editors are command-line
 * shims, which can only be started through cmd.exe, so those folder names are refused when they contain characters
 * cmd.exe would read.
 */
import { spawn } from 'node:child_process';

export interface Opener { cmd: string; args: string[]; shell?: boolean }

/** Editors this tab knows, with the command that opens a folder in each. */
export const EDITORS: Record<string, { command: string; platforms?: NodeJS.Platform[]; label: string }> = {
  code: { command: 'code', label: 'Visual Studio Code' },
  cursor: { command: 'cursor', label: 'Cursor' },
  zed: { command: 'zed', label: 'Zed' },
  subl: { command: 'subl', label: 'Sublime Text' },
  idea: { command: 'idea', label: 'IntelliJ IDEA' },
  eclipse: { command: 'eclipse', label: 'Eclipse' },
  studio: { command: 'studio', label: 'Android Studio' },
  pycharm: { command: 'pycharm', label: 'PyCharm' },
  webstorm: { command: 'webstorm', label: 'WebStorm' },
  rider: { command: 'rider', label: 'Rider' },
  devenv: { command: 'devenv', platforms: ['win32'], label: 'Visual Studio' },
  xcode: { command: 'Xcode', platforms: ['darwin'], label: 'Xcode' },
};

const UNSAFE_ON_WINDOWS = /[&|<>^%!"]/;

export function folderOpener(dir: string, platform: NodeJS.Platform = process.platform): Opener {
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [dir] };
  if (platform === 'darwin') return { cmd: 'open', args: [dir] };
  return { cmd: 'xdg-open', args: [dir] };
}

export function terminalOpener(dir: string, platform: NodeJS.Platform = process.platform): Opener {
  if (platform === 'win32') return { cmd: 'cmd.exe', args: ['/d', '/c', 'start', '""', '/D', dir, 'cmd.exe'] };
  if (platform === 'darwin') return { cmd: 'open', args: ['-a', 'Terminal', dir] };
  return { cmd: 'x-terminal-emulator', args: [`--working-directory=${dir}`] };
}

export function editorOpener(dir: string, tool = 'code', platform: NodeJS.Platform = process.platform): Opener {
  const known = EDITORS[tool];
  if (!known) throw new Error(`no editor '${tool}': OneCrew does not know how to open it. Known: ${Object.keys(EDITORS).join(', ')}. Try: editor <project> code`);
  if (known.platforms && !known.platforms.includes(platform)) throw new Error(`${known.label} is not available on this system, so nothing was opened. Try another editor, or folder <project> for the file manager`);
  if (platform === 'darwin' && tool === 'xcode') return { cmd: 'open', args: ['-a', 'Xcode', dir] };
  if (platform === 'win32') {
    if (UNSAFE_ON_WINDOWS.test(dir)) throw new Error('this folder name has characters Windows command lines cannot pass safely, so no editor was opened. Try: folder <project>, to open it in the file manager');
    return { cmd: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', known.command, dir], shell: false };
  }
  return { cmd: known.command, args: [dir] };
}

/** Starts the program detached, so the product keeps running. A failure to start is reported with what to check. */
export function runOpener(o: Opener, label: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(o.cmd, o.args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => fail(new Error(`could not start ${label}: is it installed and on your PATH?`)));
    child.on('spawn', () => { child.unref(); done(`opened ${label}`); });
  });
}
