/**
 * `onecrew deck shortcut`: a double-click launcher that opens the deck for one folder. It never overwrites a file that
 * differs from what it would write.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Launcher {
  file: string;
  platform: NodeJS.Platform;
  content: string;
}

export const LAUNCHERS: Launcher[] = [
  // `call`, or control never returns from onecrew.cmd and a failure closes the window before it can be read.
  { file: 'onecrew-deck.cmd', platform: 'win32', content: '@echo off\r\nrem Opens the onecrew deck for this folder.\r\ncd /d "%~dp0"\r\ncall onecrew deck\r\nif errorlevel 1 pause\r\n' },
  { file: 'onecrew-deck.command', platform: 'darwin', content: '#!/bin/sh\n# Opens the onecrew deck for this folder.\ncd "$(dirname "$0")" || exit 1\nexec onecrew deck\n' },
  { file: 'onecrew-deck.desktop', platform: 'linux', content: '[Desktop Entry]\nType=Application\nName=onecrew deck\nComment=Run and watch every project in this folder\nExec=sh -c \'cd "$(dirname "$1")" && onecrew deck\' onecrew-deck %k\nTerminal=true\n' },
];

/** Writes the launcher for this operating system, or all three. Returns one line per file saying what happened. */
export function writeShortcuts(root: string, all: boolean, platform: NodeJS.Platform = process.platform): string[] {
  const wanted = all ? LAUNCHERS : LAUNCHERS.filter((l) => l.platform === (platform === 'win32' || platform === 'darwin' ? platform : 'linux'));
  return wanted.map((l) => {
    const path = join(root, l.file);
    if (existsSync(path)) {
      return readFileSync(path, 'utf8') === l.content ? `${l.file} is already there.` : `${l.file} exists and is different, so it was left alone.`;
    }
    writeFileSync(path, l.content);
    if (l.platform !== 'win32') { try { chmodSync(path, 0o755); } catch { /* the file system has no execute bit */ } }
    return `wrote ${path}`;
  });
}
