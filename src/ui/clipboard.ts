/**
 * Puts text on the system clipboard with the platform's own program. No program means an error that says so: a copy
 * that silently went nowhere is worse than none.
 */
import { osc52 } from './select.ts';
import { spawn } from 'node:child_process';

export interface Tool { cmd: string; args: string[]; input: (text: string) => Buffer }

export function clipboardTools(platform: NodeJS.Platform): Tool[] {
  // clip.exe reads the console's code page unless the text arrives as UTF-16 with a byte order mark.
  if (platform === 'win32') return [{ cmd: 'clip.exe', args: [], input: (t) => Buffer.from(`﻿${t}`, 'utf16le') }];
  const utf8 = (t: string) => Buffer.from(t, 'utf8');
  if (platform === 'darwin') return [{ cmd: 'pbcopy', args: [], input: utf8 }];
  return [{ cmd: 'wl-copy', args: [], input: utf8 }, { cmd: 'xclip', args: ['-selection', 'clipboard'], input: utf8 }, { cmd: 'xsel', args: ['--clipboard', '--input'], input: utf8 }];
}

const run = (tool: Tool, text: string): Promise<boolean> => new Promise((done) => {
  const child = spawn(tool.cmd, tool.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  child.on('error', () => done(false));
  child.on('close', (code) => done(code === 0));
  child.stdin.on('error', () => undefined);
  child.stdin.end(tool.input(text));
});

/** The terminal is asked first, which also works over a remote session; the system's program then makes sure. */
export function copySelection(text: string, write: (sequence: string) => void, tools?: Tool[]): Promise<string> {
  write(osc52(text));
  return copyText(text, tools);
}

export async function copyText(text: string, tools: Tool[] = clipboardTools(process.platform)): Promise<string> {
  for (const tool of tools) if (await run(tool, text)) return tool.cmd;
  throw new Error(`nothing could copy to the clipboard: none of ${tools.map((t) => t.cmd).join(', ')} is installed or answered. Install one of them, or select the text with the mouse`);
}
