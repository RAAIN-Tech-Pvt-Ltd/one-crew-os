/** A secret store on the operating system's own store, so a credential is never in a file or in settings. */
import { execFileSync } from 'node:child_process';
import type { SecretStore } from './types.ts';

export type Run = (file: string, args: string[], input?: string) => string;
const SERVICE = 'onecrew';
export const SECRET_NAME = /^[A-Za-z0-9._-]{1,128}$/;
/** The stores take limited sizes (2,560 bytes on Windows, one command line on macOS), so a long secret is kept in parts. */
const PART = 1200;
const PARTS = /^onecrew-parts:(\d+):/;

const real: Run = (file, args, input) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], ...(input === undefined ? {} : { input }) });

/**
 * Windows Credential Manager has no command that prints a stored secret, so PowerShell calls its own functions. One
 * request a line on standard input, so a secret is never on a command line; one answer a line, `=<value>` or `-`.
 */
export const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OneCrewCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Item { public int Flags; public int Type; public string Target; public string Comment; public long Written; public int Size; public IntPtr Blob; public int Persist; public int Count; public IntPtr Attributes; public string Alias; public string User; }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWriteW(ref Item item, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, int type, int flags, out IntPtr item);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr item);
  public static void Set(string target, string value) {
    byte[] bytes = Encoding.UTF8.GetBytes(value);
    IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      Item item = new Item { Type = 1, Target = target, Size = bytes.Length, Blob = blob, Persist = 2, User = "onecrew" };
      if (!CredWriteW(ref item, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(blob); }
  }
  public static string Get(string target) {
    IntPtr found;
    if (!CredReadW(target, 1, 0, out found)) return null;
    try {
      Item item = (Item)Marshal.PtrToStructure(found, typeof(Item));
      byte[] bytes = new byte[item.Size];
      Marshal.Copy(item.Blob, bytes, 0, item.Size);
      return Encoding.UTF8.GetString(bytes);
    } finally { CredFree(found); }
  }
  public static void Delete(string target) { CredDeleteW(target, 1, 0); }
}
'@
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split([char]9)
  $value = $null
  if ($p[0] -eq 'set') { [OneCrewCredential]::Set($p[1], [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[2]))) }
  if ($p[0] -eq 'delete') { [OneCrewCredential]::Delete($p[1]) }
  if ($p[0] -eq 'get') { $value = [OneCrewCredential]::Get($p[1]) }
  if ($null -eq $value) { [Console]::Out.WriteLine('-') } else { [Console]::Out.WriteLine('=' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))) }
}
`;

/** macOS Keychain (`security`), the freedesktop Secret Service (`secret-tool`) and Windows Credential Manager. */
export class KeychainSecrets implements SecretStore {
  readonly id = 'keychain';
  private readonly run: Run;
  private readonly platform: NodeJS.Platform;
  constructor(run: Run = real, platform: NodeJS.Platform = process.platform) { this.run = run; this.platform = platform; }

  private windows(line: string): string | undefined {
    const out = this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')], `${line}\n`).trim();
    return out.startsWith('=') ? Buffer.from(out.slice(1), 'base64').toString('utf8') : undefined;
  }
  private getPart(name: string): string | undefined {
    try {
      if (this.platform === 'win32') return this.windows(`get\t${SERVICE}/${name}`) || undefined;
      const out = this.platform === 'darwin'
        ? this.run('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'])
        : this.run('secret-tool', ['lookup', 'service', SERVICE, 'name', name]);
      return out.replace(/\r?\n$/, '') || undefined;
    } catch { return undefined; }
  }
  private setPart(name: string, value: string): void {
    if (this.platform === 'win32') this.windows(`set\t${SERVICE}/${name}\t${Buffer.from(value).toString('base64')}`);
    // `security -i` reads its command from standard input, so the secret is on no command line; -X takes it in hex, so nothing in it is a quote.
    else if (this.platform === 'darwin') this.run('security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${name} -X ${Buffer.from(value).toString('hex')}\n`);
    else this.run('secret-tool', ['store', '--label', `OneCrew OS: ${name}`, 'service', SERVICE, 'name', name], value);
  }
  private deletePart(name: string): void {
    try {
      if (this.platform === 'win32') this.windows(`delete\t${SERVICE}/${name}`);
      else if (this.platform === 'darwin') this.run('security', ['delete-generic-password', '-s', SERVICE, '-a', name]);
      else this.run('secret-tool', ['clear', 'service', SERVICE, 'name', name]);
    } catch { /* it was not there */ }
  }

  get(name: string): string | undefined {
    if (!SECRET_NAME.test(name)) throw new Error(`invalid secret name '${name}'`);
    const first = this.getPart(name);
    const m = first === undefined ? null : PARTS.exec(first);
    if (!m) return first;
    const rest = Array.from({ length: Number(m[1]) - 1 }, (_, i) => this.getPart(`${name}.part${i + 1}`));
    return rest.includes(undefined) ? undefined : first!.slice(m[0].length) + rest.join('');
  }
  set(name: string, value: string): void {
    if (!SECRET_NAME.test(name) || name.length > 110) throw new Error(`invalid secret name '${name}'`);
    if (!value) throw new Error(`the secret ${name} is empty`);
    this.delete(name);
    const parts = value.match(new RegExp(`[\\s\\S]{1,${PART}}`, 'g'))!;
    try {
      // The first part is written last: until it is there, nothing reads the others.
      for (const [i, part] of [...parts.entries()].slice(1)) this.setPart(`${name}.part${i}`, part);
      this.setPart(name, parts.length > 1 ? `onecrew-parts:${parts.length}:${parts[0]}` : value);
    } catch { /* checked next */ }
    // A store that is locked or missing must not look like it worked.
    if (this.get(name) !== value) throw new Error(`the operating system's secret store did not keep ${name}${this.platform === 'linux' ? '; on a server without one, set ONECREW_SECRETS_KEY to use an encrypted file' : ''}`);
  }
  delete(name: string): void {
    if (!SECRET_NAME.test(name)) throw new Error(`invalid secret name '${name}'`);
    const m = PARTS.exec(this.getPart(name) ?? '');
    this.deletePart(name);
    for (let i = 1; i < Number(m?.[1] ?? 1); i++) this.deletePart(`${name}.part${i}`);
  }
}
