/**
 * A stand-in for the company's Google Drive, kept in one JSON file (build now, connect later). It answers the
 * same port as the Google adapter, so the layout, the access checks and the exports are built and tested before the
 * company connects its Drive. It never deletes a file either.
 */
import { randomBytes } from 'node:crypto';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { DriveApi, DriveFile, DrivePermission } from './api.ts';
import { DOC, FOLDER, SHEET } from './api.ts';

interface Stored extends DriveFile { permissions: DrivePermission[]; text?: string }
interface State { version: 1; files: Record<string, Stored> }

export class StandInDrive implements DriveApi {
  readonly kind = 'stand-in' as const;
  private memory: State = { version: 1, files: {} };
  /** A file path keeps the stand-in between runs; without one it lives in memory, as the tests use it. */
  private readonly path: string | undefined;
  private readonly sharing: DrivePermission[];
  constructor(path?: string, sharing: DrivePermission[] = [{ type: 'domain', role: 'writer', domain: 'example.com' }]) {
    this.path = path;
    this.sharing = sharing;
    if (path) this.memory = readRecord<State>(path, this.memory);
  }

  private save(): void { if (this.path) writeJsonAtomic(this.path, this.memory); }
  private get(id: string): Stored | undefined { return this.memory.files[id]; }
  private view(f: Stored): DriveFile { return { id: f.id, name: f.name, mimeType: f.mimeType, parents: [...f.parents], modifiedTime: f.modifiedTime, webViewLink: `standin://${f.id}` }; }

  /** The top folder the company gives OneCrew; made once. */
  root(name = 'Company'): DriveFile {
    const found = Object.values(this.memory.files).find((f) => !f.parents.length && f.name === name && f.mimeType === FOLDER);
    if (found) return this.view(found);
    const f: Stored = { id: 'root-' + randomBytes(4).toString('hex'), name, mimeType: FOLDER, parents: [], modifiedTime: new Date().toISOString(), permissions: [...this.sharing] };
    this.memory.files[f.id] = f;
    this.save();
    return this.view(f);
  }

  async children(folderId: string): Promise<DriveFile[]> { return Object.values(this.memory.files).filter((f) => f.parents.includes(folderId)).map((f) => this.view(f)); }
  async file(fileId: string): Promise<DriveFile | undefined> { const f = this.get(fileId); return f ? this.view(f) : undefined; }
  async find(words: string[], limit: number): Promise<DriveFile[]> {
    const files = Object.values(this.memory.files).filter((f) => f.mimeType !== FOLDER);
    const hits = (f: Stored): number => { const t = `${f.name} ${f.text ?? ''}`.toLowerCase(); return words.filter((w) => t.includes(w.toLowerCase())).length; };
    const found = words.length ? files.filter((f) => hits(f)).sort((a, b) => hits(b) - hits(a)) : files.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
    return found.slice(0, limit).map((f) => this.view(f));
  }
  async permissions(fileId: string): Promise<DrivePermission[]> { return (this.get(fileId)?.permissions ?? []).map((p, i) => ({ ...p, id: String(i) })); }
  async content(fileId: string): Promise<string> { return this.get(fileId)?.text ?? ''; }
  /** Office and PDF files are kept as base64 text here. */
  async bytes(file: Pick<DriveFile, 'id' | 'mimeType'>): Promise<Buffer> {
    const text = this.get(file.id)?.text ?? '';
    return Buffer.from(text, /^application\/(pdf|vnd\.openxml)/.test(file.mimeType) ? 'base64' : 'utf8');
  }

  async create(parentId: string, name: string, mimeType: string, body?: { text: string; type: string }): Promise<DriveFile> {
    const parent = this.get(parentId);
    if (!parent) throw new Error(`no folder ${parentId}`);
    const type = mimeType === SHEET || mimeType === DOC || mimeType === FOLDER ? mimeType : body?.type ?? mimeType;
    // A new file takes its folder's sharing, as a file made in a Drive folder does.
    const f: Stored = { id: 'f-' + randomBytes(6).toString('hex'), name, mimeType: type, parents: [parentId], modifiedTime: new Date().toISOString(), permissions: parent.permissions.map((p) => ({ ...p })), ...(body ? { text: body.text } : {}) };
    this.memory.files[f.id] = f;
    this.save();
    return this.view(f);
  }

  async update(fileId: string, body: { text: string; type: string }): Promise<DriveFile> {
    const f = this.get(fileId);
    if (!f) throw new Error(`no file ${fileId}`);
    f.text = body.text;
    f.modifiedTime = new Date().toISOString();
    this.save();
    return this.view(f);
  }

  async sharedWith(email: string): Promise<DriveFile[]> {
    return Object.values(this.memory.files).filter((f) => f.permissions.some((p) => p.type === 'user' && p.emailAddress?.toLowerCase() === email.toLowerCase())).map((f) => this.view(f));
  }
  async unshare(fileId: string, permissionId: string): Promise<void> {
    const f = this.get(fileId);
    if (!f) throw new Error(`no file ${fileId}`);
    f.permissions = f.permissions.filter((_, i) => String(i) !== permissionId);
    this.save();
  }

  async grant(fileId: string, permission: Omit<DrivePermission, 'id'>): Promise<void> {
    const f = this.get(fileId);
    if (!f) throw new Error(`no file ${fileId}`);
    f.permissions.push({ ...permission });
    this.save();
  }
  async place(fileId: string, to: { name?: string; folder?: string }): Promise<DriveFile> {
    const f = this.get(fileId);
    if (!f || (to.folder && !this.get(to.folder))) throw new Error(`no file ${fileId}`);
    if (to.name) f.name = to.name;
    if (to.folder) f.parents = [to.folder];
    this.save();
    return this.view(f);
  }

  /** Sharing changed as a person would change it in Drive: used by tests and to set the stand-in up. */
  share(fileId: string, permissions: DrivePermission[]): void {
    const f = this.get(fileId);
    if (!f) throw new Error(`no file ${fileId}`);
    f.permissions = permissions.map((p) => ({ ...p }));
    this.save();
  }
}
