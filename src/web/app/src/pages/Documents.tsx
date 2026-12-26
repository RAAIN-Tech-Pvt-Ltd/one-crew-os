// The company's documents this person may open: found, read, changed and downloaded here, each one checked by the server.
import { useState } from 'react';
import { ArrowLeft, Download, FileText, Laptop, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { act, can, get, onHost, useApi } from '../api.ts';
import { EmptyState, Loader, Notice, openCompany, PageHeader, perform } from '../components/app.tsx';
import { FormAction } from '../components/forms.tsx';
import { Link } from '../components/Link.tsx';
import { Listed } from '../components/list.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent } from '../components/ui/card.tsx';
import { Textarea } from '../components/ui/input.tsx';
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
  <EmptyState icon={Laptop} title={`${what} is on your company's server`} action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => openCompany(true, path)}>Show the company's</Button><Button variant="outline" asChild><Link to="/server">Connect to a server</Link></Button></div>}>One person working alone needs none of it: the files are in your own folder.</EmptyState>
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
  if (!onHost) return <><PageHeader icon={FileText} title="Documents" /><OnlyOnServer what="The company's documents" path="/documents" /></>;
  return <><PageHeader icon={FileText} title="Documents" description="The company documents you may open. Search and the chat answer from the same ones." />{path ? <One key={path} path={path} /> : <All />}</>;
}
function All() {
  const data = useApi<{ documents: Doc[]; changes: boolean }>('documents');
  return <Loader loaded={data}>{(d) => <Card><CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3 pt-5">
    {d.changes && d.documents.some((x) => x.level !== 'view') ? <div><FormAction action="document-save" label="New document" size="sm" icon={Plus} title="New document" submit="Create" onDone={data.reload} fields={[{ name: 'path', label: 'Folder and name', required: true, placeholder: 'company/policies/travel.md' }, { name: 'text', label: 'Text', kind: 'area' }]} /></div> : null}
    {d.documents.length ? <Listed items={d.documents} text={(x) => x.path} label="documents" loose filter={{ label: 'Folder', of: (x) => (x.path.includes('/') ? x.path.split('/')[0]! : 'Top folder') }}>{(shown) => <ul className="divide-y rounded-lg border">{shown.map((x) => (
      <li key={x.path} className="flex items-center gap-2 px-3 py-2.5 text-sm"><FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><Link to={`/documents?path=${encodeURIComponent(x.path)}`} className="min-w-0 flex-1 break-words font-medium hover:underline">{x.path}</Link><Badge variant="secondary">{LEVEL_WORDS[x.level]}</Badge></li>))}</ul>}</Listed>
      : <p className="text-sm text-muted-foreground">No documents are open to you yet. A company owner opens them for a role, a department, a team or a person on the Access page.</p>}
  </CardContent></Card>}</Loader>;
}
