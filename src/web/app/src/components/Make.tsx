// Making something of an Inbox item: a GitHub issue, a document, a Google Drive file or a message. Everything the
// assistant proposed can be changed first, and the window says what one press will do and where it goes.
import { useState } from 'react';
import { CircleDot, FileText, HardDrive, LoaderCircle, MessageSquare, type LucideIcon } from 'lucide-react';
import { act, onHost } from '../api.ts';
import type { MySettings } from './choices.tsx';
import { Link } from './Link.tsx';
import { Notice, perform } from './app.tsx';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Field, Input, NativeSelect, Textarea } from './ui/input.tsx';

export type MakeKind = 'issue' | 'document' | 'drive' | 'chat';
export interface Draft { to: MakeKind; repo?: string; folder?: string; app?: string; type?: string; title: string; text: string }

export const MAKES: Record<MakeKind, { name: string; button: string; again: string; icon: LucideIcon; does: string }> = {
  issue: { name: 'GitHub issue', button: 'Create GitHub issue', again: 'Comment on the issue', icon: CircleDot, does: 'Creates an issue in the repository you choose, as you.' },
  document: { name: 'Document in a repository', button: 'Open a pull request', again: 'Update the document', icon: FileText, does: 'Opens a draft pull request that adds the text as a document. Nothing is merged.' },
  drive: { name: 'Google Drive document', button: 'Save to Google Drive', again: 'Save to Google Drive', icon: HardDrive, does: 'Writes a new document in the company folder you choose.' },
  chat: { name: 'Message to me', button: 'Send it to me', again: 'Send it to me', icon: MessageSquare, does: 'Sends the text to you in the chat app you choose.' },
};
const KINDS = [['', 'Not set'], ['bug', 'Bug'], ['improvement', 'Improvement'], ['gap', 'Something missing'], ['feature', 'Feature'], ['task', 'Task']] as const;

/** Why this cannot be made yet, and where that is put right. */
function lacking(to: MakeKind, s: MySettings | undefined): string | undefined {
  if (!s) return undefined;
  if ((to === 'issue' || to === 'document') && s.places.github) return s.places.github;
  if (to === 'drive' && !s.places.folders.length) return 'The company Google Drive is not connected, or has no folder you may write to.';
  if (to === 'chat' && !s.places.apps.length) return 'No chat app knows you yet. Connect one, then link yourself.';
  return undefined;
}

export interface MakeProps {
  id: string; draft: Draft; settings: MySettings | undefined;
  /** What was made of this before, which gets a comment or an update. */
  again?: string;
  /** The profiles that may answer, where the server does not know who is asking. */
  owners?: string[]; onClose: () => void; onDone: () => void;
}
export function MakeDialog({ id, draft, settings, again, owners, onClose, onDone }: MakeProps) {
  const [d, setD] = useState<Draft>({ repo: '', folder: '', app: '', type: '', ...draft });
  const [by, setBy] = useState(''), [authority, setAuthority] = useState(owners?.[0] ?? ''), [busy, setBusy] = useState(false);
  const set = (c: Partial<Draft>) => setD((x) => ({ ...x, ...c }));
  const p = settings?.places, repos = [...new Set([...(draft.repo ? [draft.repo] : []), ...(p?.repos ?? [])])], inRepo = d.to === 'issue' || d.to === 'document';
  const folder = d.folder || p?.folders[0]?.value || '', app = d.app || p?.apps[0]?.value || '', repo = d.repo || (repos.length === 1 ? repos[0]! : '');
  const why = lacking(d.to, settings), m = MAKES[d.to], onto = d.to === draft.to && again && repo === draft.repo ? again : undefined;
  const ready = !busy && !why && Boolean(d.title.trim() && d.text.trim()) && (inRepo ? Boolean(repo.trim()) : d.to === 'drive' ? Boolean(folder) : Boolean(app)) && (!owners || Boolean(by.trim()));
  const go = async () => {
    setBusy(true);
    const make = { to: d.to, title: d.title, text: d.text, ...(inRepo ? { repo: repo.trim() } : {}), ...(d.to === 'issue' && d.type ? { type: d.type } : {}), ...(d.to === 'drive' ? { folder } : {}), ...(d.to === 'chat' ? { app } : {}) };
    if (await perform(() => act('inbox-approve', { id, confirm: true, make, ...(owners ? { by, authority } : {}) }), onDone)) onClose();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{onto ? m.again : m.button}</DialogTitle><DialogDescription>{onto ? `This was already made as ${onto}. It is updated there, so there are never two.` : m.does} Nothing is written until you press the button.</DialogDescription></DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ready) void go(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="What to make" htmlFor="make-to"><NativeSelect id="make-to" value={d.to} onChange={(e) => set({ to: e.target.value as MakeKind })}>{(Object.keys(MAKES) as MakeKind[]).map((k) => <option key={k} value={k}>{MAKES[k].name}{lacking(k, settings) ? ' (not connected)' : ''}</option>)}</NativeSelect></Field>
            {inRepo ? (repos.length
              ? <Field label="Repository" htmlFor="make-repo"><NativeSelect id="make-repo" value={repo} onChange={(e) => set({ repo: e.target.value })}>{repos.length > 1 && !draft.repo ? <option value="">Choose one</option> : null}{repos.map((r) => <option key={r}>{r}</option>)}</NativeSelect></Field>
              : <Field label="Repository" hint="As owner/name, such as acme/shop" htmlFor="make-repo"><Input id="make-repo" value={d.repo} onChange={(e) => set({ repo: e.target.value })} placeholder="owner/name" /></Field>) : null}
            {d.to === 'drive' && p?.folders.length ? <Field label="Folder" htmlFor="make-folder"><NativeSelect id="make-folder" value={folder} onChange={(e) => set({ folder: e.target.value })}>{p.folders.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</NativeSelect></Field> : null}
            {d.to === 'chat' && p?.apps.length ? <Field label="Chat app" htmlFor="make-app"><NativeSelect id="make-app" value={app} onChange={(e) => set({ app: e.target.value })}>{p.apps.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</NativeSelect></Field> : null}
          </div>
          {why ? <Notice>{why} {inRepo && !onHost ? null : <Link to="/connections" className="underline">Open Connections</Link>}</Notice> : null}
          {onto ? null : <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <Field label="Title" htmlFor="make-title"><Input id="make-title" value={d.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} /></Field>
            {d.to === 'issue' ? <Field label="Kind" htmlFor="make-type"><NativeSelect id="make-type" value={d.type} onChange={(e) => set({ type: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect></Field> : null}
          </div>}
          <Field label={onto && d.to === 'issue' ? 'Comment' : 'Text'} htmlFor="make-text"><Textarea id="make-text" className="min-h-48 font-mono text-xs" value={d.text} onChange={(e) => set({ text: e.target.value })} /></Field>
          {owners ? <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Your employee id" htmlFor="make-by"><Input id="make-by" value={by} onChange={(e) => setBy(e.target.value)} autoComplete="off" /></Field>
            <Field label="Answering as" htmlFor="make-as"><NativeSelect id="make-as" value={authority} onChange={(e) => setAuthority(e.target.value)}>{owners.map((o) => <option key={o}>{o}</option>)}</NativeSelect></Field>
          </div> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready}>{busy ? <LoaderCircle className="animate-spin" /> : <m.icon />}{busy ? 'Working' : onto ? m.again : m.button}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
