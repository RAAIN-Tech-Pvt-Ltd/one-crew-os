/**
 * Node's raw mode on Windows asks the console for key events only, so a terminal's mouse reports never arrive. Turning
 * on "virtual terminal input" makes the console pass them through as text. A short PowerShell child sets it, because it
 * shares this console and Node offers no way to. Raw mode off, which Node does on leaving, resets the console's mode.
 */
import { spawn } from 'node:child_process';

const SCRIPT = `$ErrorActionPreference='Stop'
Add-Type -Name Console -Namespace OneCrew -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
$h = [OneCrew.Console]::GetStdHandle(-10); $m = 0
if (-not [OneCrew.Console]::GetConsoleMode($h, [ref]$m)) { exit 2 }
# virtual terminal input on, quick edit off (it keeps clicks for itself); extended flags make that take effect
$n = ($m -bor 0x200 -bor 0x80) -band (-bnot 0x40)
if (-not [OneCrew.Console]::SetConsoleMode($h, [uint32]$n)) { exit 3 }`;

/** True when the console now passes mouse reports through. */
export function enableWindowsMouse(): Promise<boolean> {
  return new Promise((done) => {
    // Not hidden: a hidden child gets a console of its own, and the mode set would be that one's.
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { stdio: ['inherit', 'ignore', 'ignore'], timeout: 20_000 });
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}
