/** Files a person names in a command. When one cannot be read or written, the answer says which and why in plain words. */
import { readFileSync, writeFileSync } from 'node:fs';

const WHY: Readonly<Record<string, string>> = { ENOENT: 'there is no such file', ENOTDIR: 'there is no such file', EISDIR: 'that is a folder', EACCES: 'you may not open it', EPERM: 'you may not open it', ENOSPC: 'the disk is full', EROFS: 'the disk is read-only' };

function plain<T>(path: string, verb: 'read' | 'write', run: () => T): T {
  try { return run(); } catch (e) {
    const why = WHY[(e as NodeJS.ErrnoException).code ?? ''];
    throw why ? new Error(`could not ${verb} ${path}: ${verb === 'write' && why.startsWith('there is no') ? 'there is no such folder' : why}`) : e;
  }
}

export const readNamed = (path: string): string => plain(path, 'read', () => readFileSync(path, 'utf8'));
export const writeNamed = (path: string, text: string): void => plain(path, 'write', () => writeFileSync(path, text));
export function jsonNamed(path: string): unknown {
  const text = readNamed(path);
  try { return JSON.parse(text); } catch (e) { throw new Error(`could not read ${path}: it is not JSON (${(e as Error).message})`); }
}
