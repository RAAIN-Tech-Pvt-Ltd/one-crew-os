// The company's documents this person may open: found, read, changed and downloaded here, each one checked by the server.
import { useState } from 'react';
import { ArrowLeft, ChevronRight, Download, FileText, Folder, Laptop, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { act, can, get, onHost, useApi } from '../api.ts';
import { EmptyState, Loader, Notice, openCompany, PageHeader, perform } from '../components/app.tsx';
import { Link } from '../components/Link.tsx';
import { Listed } from '../components/list.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, Textarea } from '../components/ui/input.tsx';
import { ALL, fromPaths, Tree } from '../components/Tree.tsx';
import { setQuery, useLocation } from '../router.ts';

type Level = 'view' | 'edit' | 'manage';
interface Doc { path: string; bytes: number; level: Level }
interface Opened extends Doc { text: string; whole: boolean; hash: string }
export const LEVEL_WORDS: Record<Level, string> = { view: 'View', edit: 'Edit', manage: 'Manage' };

/** Gives a file the server sent as text to the browser to keep. */
export async function download(from: string): Promise<void> {
  try {
    const f = await get<{ name: string; data: string }>(from), url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))])), a = document.createElement('a');
    a.href = url; a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (e) { toast.error('Not downloaded', { description: (e as Error).message }); }
}
export const OnlyOnServer = ({ what, path }: { what: string; path: string }) => (
  <EmptyState icon={Laptop} title={`${what} on your company's server`} action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => openCompany(true, path)}>Show the company's</Button><Button variant="outline" asChild><Link to="/server">Connect to a server</Link></Button></div>}>One person working alone needs none of it: the files are in your own folder.</EmptyState>
);

function One({ path }: { path: string }) {
  const data = useApi<Opened>(`document?path=${encodeURIComponent(path)}`), [draft, setDraft] = useState<{ text: string; hash: string } | null>(null), [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); if (draft && await perform(() => act('document-save', { path, text: draft.text, hash: draft.hash }), data.reload)) setDraft(null); setBusy(false); };
  return <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
    <div><Button variant="ghost" size="sm" onClick={() => setQuery('path', '')}><ArrowLeft />All documents</Button></div>
    <Loader loaded={data}>{(d) => <Card><CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4 pt-5">
      <div className="flex flex-wrap items-center gap-2"><h2 className="min-w-0 flex-1 break-words text-base font-semibold">{d.path}</h2><Badge variant="secondary">{LEVEL_WORDS[d.level]}</Badge>
        {draft ? null : <>{d.whole && d.level !== 'view' && can('document-save') ? <Button size="sm" variant="outline" onClick={() => setDraft({ text: d.text, hash: d.hash })}><Pencil />Edit</Button> : null}<Button size="sm" variant="outline" onClick={() => void download(`document-file?path=${encodeURIComponent(path)}`)}><Download />Download</Button></>}
      </div>
      {draft ? <><Textarea aria-label={`Text of ${d.path}`} className="min-h-96 font-mono text-xs" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button><Button disabled={busy || draft.text === d.text} onClick={() => void save()}>Save</Button></div></>
        : d.text ? <>{d.whole || /\.(md|mdx|txt|csv|json|ya?ml)$/i.test(d.path) ? null : <Notice tone="info">The words of this file. Download it to see it as it was made.</Notice>}
          {/\.mdx?$/i.test(d.path) ? <Markdown text={d.text} /> : <pre tabIndex={0} aria-label={`Text of ${d.path}`} className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/50 p-3 text-xs">{d.text}</pre>}</>
          : <p className="text-sm text-muted-foreground">This file has no text to show. Download it to open it.</p>}
    </CardContent></Card>}</Loader>
  </div>;
}

export function DocumentsPage() {
  const { query } = useLocation(), path = query.get('path');
  if (!onHost) return <><PageHeader icon={FileText} title="Documents" /><OnlyOnServer what="The company's documents are" path="/documents" /></>;
  return <><PageHeader icon={FileText} title="Documents" description="The company documents you may open. Search and the chat answer from the same ones." />{path ? <One key={path} path={path} /> : <All />}</>;
}
const TYPE = /\.[a-z0-9]{1,5}$/i;
/** Folders on the left, what the chosen one holds on the right, and the way there above it. */
function All() {
  const data = useApi<{ documents: Doc[]; changes: boolean }>('documents'), { query } = useLocation(), folder = query.get('folder') ?? '';
  const open = (f: string) => setQuery('folder', f === ALL ? '' : f);
  return <Loader loaded={data}>{(d) => {
    const folders = [...new Set(d.documents.flatMap((x) => { const s = x.path.split('/').slice(0, -1); return s.map((_, i) => s.slice(0, i + 1).join('/')); }))].sort(), at = folders.includes(folder) ? folder : '', inside = d.documents.filter((x) => !at || x.path.startsWith(`${at}/`));
    const steps = at ? at.split('/') : [], under = folders.filter((f) => (at ? f.startsWith(`${at}/`) && !f.slice(at.length + 1).includes('/') : !f.includes('/'))), here = inside.filter((x) => !x.path.slice(at ? at.length + 1 : 0).includes('/')), count = (f: string) => d.documents.filter((x) => x.path.startsWith(`${f}/`)).length;
    const mayAdd = folders.filter((f) => d.documents.some((x) => x.level !== 'view' && x.path.startsWith(`${f}/`)));
    const line = (x: Doc) => <li key={x.path} className="flex items-center gap-3 px-3 py-2.5 text-sm"><FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><Link to={`/documents?path=${encodeURIComponent(x.path)}`} className="min-w-0 flex-1 break-words font-medium hover:underline">{x.path.split('/').at(-1)}{x.path.slice(0, x.path.lastIndexOf('/')) === at ? null : <span className="block text-xs font-normal text-muted-foreground">{x.path.slice(0, Math.max(0, x.path.lastIndexOf('/')))}</span>}</Link><span className="text-xs text-muted-foreground">{x.bytes < 1024 ? `${x.bytes} B` : `${Math.round(x.bytes / 1024)} KB`}</span><Badge variant="secondary">{LEVEL_WORDS[x.level]}</Badge></li>;
    if (!d.documents.length) return <Card><EmptyState icon={FileText} title="No documents are open to you yet" action={can('access-ask') ? <Button asChild><Link to="/access">Ask for access</Link></Button> : null}>A company owner opens them for a role, a department, a team or a person on the Access page.</EmptyState></Card>;
    return <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Card className="self-start p-2"><Tree nodes={fromPaths(folders, 'All documents')} label="Folders" value={at || ALL} onSelect={open} className="max-h-[32rem] content-start overflow-y-auto" side={(n) => <span className="text-xs tabular-nums text-muted-foreground">{n.id === ALL ? d.documents.length : count(n.id)}</span>} /></Card>
      <Card className="self-start overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <nav aria-label="Where you are" className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm"><button type="button" className="cursor-pointer hover:underline" onClick={() => open('')}>All documents</button>{steps.map((s, i) => <span key={i} className="flex items-center gap-1"><ChevronRight className="size-3.5 text-muted-foreground" aria-hidden /><button type="button" className={`cursor-pointer hover:underline ${i === steps.length - 1 ? 'font-medium' : ''}`} {...(i === steps.length - 1 ? { 'aria-current': 'page' as const } : {})} onClick={() => open(steps.slice(0, i + 1).join('/'))}>{s}</button></span>)}</nav>
          {d.changes && mayAdd.length ? <NewDocument key={at} at={mayAdd.includes(at) ? at : mayAdd[0]!} folders={mayAdd} onDone={data.reload} /> : null}
        </div>
        <div className="grid gap-3 p-4">
          {under.length ? <ul aria-label="Folders in here" className="grid gap-2 @xl:grid-cols-2">{under.map((f) => <li key={f}><button type="button" className="flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm hover:bg-muted/60" onClick={() => open(f)}><Folder className="size-4 shrink-0 text-primary" aria-hidden /><span className="min-w-0 flex-1 break-words font-medium">{f.split('/').at(-1)}</span><span className="text-xs text-muted-foreground">{count(f)} document{count(f) === 1 ? '' : 's'}</span></button></li>)}</ul> : null}
          <Listed items={at || !under.length ? here : inside} text={(x) => x.path} label="documents" loose>{(shown) => (shown.length ? <ul className="divide-y rounded-lg border">{shown.map(line)}</ul> : under.length ? null : <p className="text-sm text-muted-foreground">Nothing is in this folder.</p>)}</Listed>
        </div>
      </Card>
    </div>;
  }}</Loader>;
}
function NewDocument({ at, folders, onDone }: { at: string; folders: string[]; onDone: () => void }) {
  const [open, setOpen] = useState(false), [folder, setFolder] = useState(at), [name, setName] = useState(''), [text, setText] = useState(''), [busy, setBusy] = useState(false);
  const file = name.trim().replace(/\s+/g, '-').toLowerCase(), path = file ? `${folder}/${TYPE.test(file) ? file : `${file}.md`}` : '';
  const save = async () => { setBusy(true); if (await perform(() => act('document-save', { path, text }), onDone)) { setOpen(false); setName(''); setText(''); setQuery('path', path); } setBusy(false); };
  return <><Button size="sm" onClick={() => setOpen(true)}><Plus />New document</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogHeader><DialogTitle>New document</DialogTitle><DialogDescription>Whoever opens the folder opens this document too.</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name" htmlFor="new-doc-name" {...(path ? { hint: `Saved as ${path}` } : {})}><Input id="new-doc-name" required value={name} placeholder="Travel policy" onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid gap-2"><p className="text-sm font-medium">Folder</p><Tree nodes={fromPaths(folders)} label="Folder of the new document" value={folder} onSelect={setFolder} className="max-h-48 content-start overflow-y-auto rounded-lg border p-2" /></div>
        <Field label="Text" htmlFor="new-doc-text"><Textarea id="new-doc-text" rows={8} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <DialogFooter><Button type="submit" disabled={busy || !path}>Create</Button></DialogFooter>
      </form></DialogContent></Dialog></>;
}
