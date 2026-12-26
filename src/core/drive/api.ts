/**
 * The Google Drive port (issue 171): what OneCrew may ask of the company's Drive. It lists, reads, reads permissions,
 * creates and updates, and takes one person's own access to a file away when they leave. There is no delete, move, trash
 * or re-parenting call, so nothing here can remove or reorganise what the company already keeps; the Google adapter and the stand-in both implement only this.
 */
export interface DrivePermission {
  id?: string;
  type: 'user' | 'group' | 'domain' | 'anyone';
  role: 'reader' | 'commenter' | 'writer' | 'fileOrganizer' | 'organizer' | 'owner';
  emailAddress?: string;
  domain?: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  modifiedTime: string;
  /** Where a person opens it in Drive. */
  webViewLink?: string;
  /** Who owns it, where the Drive says; a Shared Drive's files have no owner. */
  owners?: { emailAddress?: string }[];
  /** Who it is shared with, where a search gave that together with the file. */
  permissions?: DrivePermission[];
  /** Bytes, for an uploaded file. */
  size?: string;
}

export const FOLDER = 'application/vnd.google-apps.folder';
export const SHEET = 'application/vnd.google-apps.spreadsheet';
export const DOC = 'application/vnd.google-apps.document';
export const SLIDES = 'application/vnd.google-apps.presentation';

export interface DriveApi {
  /** What this connection is: the stand-in or Google, and as which account. */
  readonly kind: 'stand-in' | 'google';
  children(folderId: string): Promise<DriveFile[]>;
  file(fileId: string): Promise<DriveFile | undefined>;
  /** Files anywhere in the Drive whose name or content has any of the words, best first; the latest files when no word is given. */
  find(words: string[], limit: number): Promise<DriveFile[]>;
  /** Read at the moment of asking, never from a cache, so a change on the Drive side counts at once. */
  permissions(fileId: string): Promise<DrivePermission[]>;
  /** The text of a file: a Google Sheet as CSV, a Google Doc or Slides as plain text, any other file as it is. */
  content(fileId: string): Promise<string>;
  /** A new folder or file under a parent. `asType` converts uploaded CSV or text into a Sheet or a Doc. */
  create(parentId: string, name: string, mimeType: string, body?: { text: string; type: string }): Promise<DriveFile>;
  /** New content for a file this connection may write; its place and name stay. */
  update(fileId: string, body: { text: string; type: string }): Promise<DriveFile>;
  /** Every file and folder shared with this address by name, whatever the role. */
  sharedWith(email: string): Promise<DriveFile[]>;
  /** Ends one permission on one file. The file stays, and so does everyone else's access. */
  unshare(fileId: string, permissionId: string): Promise<void>;
}

/** Names that must never appear on a Drive port: the guard the tests and the adapters keep. */
export const FORBIDDEN = ['delete', 'remove', 'trash', 'move', 'emptyTrash', 'addParents', 'removeParents'];
