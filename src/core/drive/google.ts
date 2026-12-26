/**
 * The Google Drive adapter. The company connects once: it makes a Google service account, shares only the
 * chosen folders or Shared Drive with that account's address, and gives OneCrew the account's key file through the
 * ONECREW_DRIVE_KEY environment variable (a path; the key itself never goes into the repository or a OneCrew file). No
 * domain-wide delegation: the account sees what was shared with it and nothing else. On a company server an owner can
 * instead sign in on Google's page, and the same file then holds that lasting access. People never connect their own
 * Drive; access.ts decides what each person may open through it.
 *
 * Only the calls on the port exist here. The one DELETE it sends ends a share; no request deletes or trashes a file.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DriveApi, DriveFile, DrivePermission } from './api.ts';
import { DOC, EXPORTS, FOLDER, SHEET, SLIDES } from './api.ts';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
/** The Drive scope; what it reaches is only what the company shared with the service account. */
export const SCOPE = 'https://www.googleapis.com/auth/drive';
const FIELDS = 'id,name,mimeType,parents,modifiedTime,webViewLink,owners(emailAddress)';
const ALL = 'supportsAllDrives=true';

export interface ServiceKey { client_email: string; private_key: string; token_uri?: string }
/** Lasting access of the account that signed in on Google's page. */
export interface OAuthKey { type: 'oauth'; client_id: string; client_secret: string; refresh_token: string; account: string; /** The employee who signed in as that account. */ by?: string }
const signedIn = (k: ServiceKey | OAuthKey): k is OAuthKey => 'refresh_token' in k;
const TOKEN = 'https://oauth2.googleapis.com/token';
type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>;

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64url');

/** A signed request for an access token, as Google's OAuth for service accounts asks. */
export function assertion(key: ServiceKey, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: key.token_uri ?? 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key.private_key);
  return `${head}.${claims}.${b64(sig)}`;
}

const quoted = (v: string): string => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export class GoogleDrive implements DriveApi {
  readonly kind = 'google' as const;
  private token: { value: string; until: number } | undefined;
  private readonly key: ServiceKey | OAuthKey;
  private readonly fetcher: Fetch;
  constructor(key: ServiceKey | OAuthKey, fetcher: Fetch = fetch as unknown as Fetch) { this.key = key; this.fetcher = fetcher; }

  /** The key file named by ONECREW_DRIVE_KEY, or nothing when the company has not connected its Drive. */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetcher?: Fetch): GoogleDrive | undefined {
    const path = env.ONECREW_DRIVE_KEY;
    if (!path) return undefined;
    const key = JSON.parse(readFileSync(path, 'utf8')) as ServiceKey | OAuthKey;
    if (!signedIn(key) && (!key.client_email || !key.private_key)) throw new Error(`${path} is not a service account key (client_email and private_key are missing)`);
    return new GoogleDrive(key, fetcher);
  }

  get account(): string { return signedIn(this.key) ? this.key.account : this.key.client_email; }

  get by(): string | undefined { return signedIn(this.key) ? this.key.by : undefined; }

  private async bearer(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const k = this.key, ask: Record<string, string> = signedIn(k) ? { grant_type: 'refresh_token', client_id: k.client_id, client_secret: k.client_secret, refresh_token: k.refresh_token } : { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(k) };
    const r = await this.fetcher(signedIn(k) ? TOKEN : k.token_uri ?? TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(ask).toString() });
    const body = JSON.parse(await r.text()) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (signedIn(k) && body.error === 'invalid_grant') throw new Error('Google ended the Drive sign-in: an owner connects Google Drive again on the Connections page');
    if (!r.ok || !body.access_token) throw new Error(`Google refused the Drive sign-in: ${body.error_description ?? r.status}`);
    this.token = { value: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async call(url: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; headers?: Record<string, string>; body?: string } = {}): Promise<string> {
    const r = await this.fetcher(url, { ...init, headers: { authorization: `Bearer ${await this.bearer()}`, ...(init.headers ?? {}) } });
    const text = await r.text();
    if (r.status === 404) throw Object.assign(new Error('not found'), { status: 404 });
    if (!r.ok) throw new Error(`Google Drive answered ${r.status}: ${text.slice(0, 200)}`);
    return text;
  }

  /** Whose Drive this is, as Google says it. */
  async email(): Promise<string> { return (JSON.parse(await this.call(`${API}/about?fields=user(emailAddress)`)) as { user: { emailAddress: string } }).user.emailAddress; }

  children(folderId: string): Promise<DriveFile[]> { return this.search(`${quoted(folderId)} in parents and trashed = false`); }
  sharedWith(email: string): Promise<DriveFile[]> { return this.search(`(${['owners', 'writers', 'readers'].map((r) => `${quoted(email)} in ${r}`).join(' or ')}) and trashed = false`); }
  async unshare(fileId: string, permissionId: string): Promise<void> {
    await this.call(`${API}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?${ALL}`, { method: 'DELETE' });
  }

  async grant(fileId: string, permission: Omit<DrivePermission, 'id'>): Promise<void> {
    await this.call(`${API}/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false&${ALL}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(permission) });
  }
  async place(fileId: string, to: { name?: string; folder?: string }): Promise<DriveFile> {
    const from = to.folder ? (await this.file(fileId))?.parents ?? [] : [];
    const move = to.folder ? `&addParents=${encodeURIComponent(to.folder)}&removeParents=${encodeURIComponent(from.join(','))}` : '';
    return JSON.parse(await this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=${FIELDS}&${ALL}${move}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(to.name ? { name: to.name } : {}) })) as DriveFile;
  }

  private async search(query: string): Promise<DriveFile[]> {
    const out: DriveFile[] = [], q = encodeURIComponent(query);
    let page = '';
    do {
      const r = JSON.parse(await this.call(`${API}/files?q=${q}&fields=nextPageToken,files(${FIELDS})&pageSize=1000&${ALL}&includeItemsFromAllDrives=true${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)) as { files: DriveFile[]; nextPageToken?: string };
      out.push(...r.files.map((f) => ({ ...f, parents: f.parents ?? [] })));
      page = r.nextPageToken ?? '';
    } while (page);
    return out;
  }

  async find(words: string[], limit: number): Promise<DriveFile[]> {
    const any = words.map((w) => `fullText contains ${quoted(w)}`).join(' or ');
    const q = encodeURIComponent(`trashed = false and mimeType != '${FOLDER}'${any ? ` and (${any})` : ''}`);
    // Google orders a text search by how well it matches, and takes no other order with one.
    const r = JSON.parse(await this.call(`${API}/files?q=${q}&fields=files(${FIELDS},size,permissions(id,type,role,emailAddress,domain))&pageSize=${limit}&corpora=allDrives&${ALL}&includeItemsFromAllDrives=true${any ? '' : '&orderBy=modifiedTime%20desc'}`)) as { files: DriveFile[] };
    return r.files.map((f) => ({ ...f, parents: f.parents ?? [] }));
  }

  async file(fileId: string): Promise<DriveFile | undefined> {
    try { const f = JSON.parse(await this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=${FIELDS}&${ALL}`)) as DriveFile; return { ...f, parents: f.parents ?? [] }; } catch (e) { if ((e as { status?: number }).status === 404) return undefined; throw e; }
  }

  async permissions(fileId: string): Promise<DrivePermission[]> {
    const r = JSON.parse(await this.call(`${API}/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,type,role,emailAddress,domain)&${ALL}`)) as { permissions: DrivePermission[] };
    return r.permissions;
  }

  async content(fileId: string): Promise<string> {
    const f = await this.file(fileId);
    if (!f) return '';
    if (f.mimeType === SHEET) return this.call(`${API}/files/${encodeURIComponent(fileId)}/export?mimeType=text/csv`);
    if (f.mimeType === DOC || f.mimeType === SLIDES) return this.call(`${API}/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`);
    return this.call(`${API}/files/${encodeURIComponent(fileId)}?alt=media&${ALL}`);
  }

  async bytes(file: Pick<DriveFile, 'id' | 'mimeType'>): Promise<Buffer> {
    const as = EXPORTS[file.mimeType], id = encodeURIComponent(file.id);
    const r = await this.fetcher(`${API}/files/${id}${as ? `/export?mimeType=${encodeURIComponent(as)}` : `?alt=media&${ALL}`}`, { headers: { authorization: `Bearer ${await this.bearer()}` } });
    if (!r.ok) throw new Error(r.status === 403 && as ? 'it is too large for Google to export' : `Google Drive answered ${r.status}`);
    return Buffer.from(await r.arrayBuffer!());
  }

  async create(parentId: string, name: string, mimeType: string, body?: { text: string; type: string }): Promise<DriveFile> {
    const meta = { name, parents: [parentId], mimeType };
    if (!body || mimeType === FOLDER) return JSON.parse(await this.call(`${API}/files?fields=${FIELDS}&${ALL}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(meta) })) as DriveFile;
    // One request with the metadata and the content; uploading CSV with a Sheet's type makes Google convert it.
    const edge = 'onecrew' + Date.now().toString(36);
    const multipart = `--${edge}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${edge}\r\ncontent-type: ${body.type}\r\n\r\n${body.text}\r\n--${edge}--`;
    return JSON.parse(await this.call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}&${ALL}`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${edge}` }, body: multipart })) as DriveFile;
  }

  async update(fileId: string, body: { text: string; type: string }): Promise<DriveFile> {
    return JSON.parse(await this.call(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${FIELDS}&${ALL}`, { method: 'PATCH', headers: { 'content-type': body.type }, body: body.text })) as DriveFile;
  }
}
