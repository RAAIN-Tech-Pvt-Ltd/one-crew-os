// A person's agent conversations from every computer they connected, on the company server. Only they see them.
import { useState } from 'react';
import { Bot, Copy, Laptop, NotebookText, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { act, useApi, when } from '../api.ts';
import { EmptyState, Loader, PageHeader, perform } from '../components/app.tsx';
import { Confirm } from '../components/Confirm.tsx';
import { Listed } from '../components/list.tsx';
import { Part } from '../components/SessionPanel.tsx';
import { SidePanel } from '../components/SidePanel.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';

interface Row { key: string; id: string; computer: string; workspace: string; title: string; provider: string; account: string; model?: string; at: number; cut?: boolean }
interface Talk extends Row { text: string; entries: Parameters<typeof Part>[0]['e'][] }

function Conversation({ row, onClose, onDelete }: { row: Row; onClose: () => void; onDelete: () => void }) {
  const [full, setFull] = useState(false);
  const data = useApi<Talk>(`my-conversation?key=${encodeURIComponent(row.key)}`);
  const command = 'onecrew host conversations';
  return (
    <SidePanel label="Agent conversation" icon={row.id === 'notes' ? NotebookText : Bot} title={row.title} widthKey="onecrew.session.width" start={620} full={full} setFull={setFull} onClose={onClose}
      about={<span>{row.computer} · {row.workspace}{row.model ? ` · ${row.model}` : ''}</span>}
      actions={<Button variant="ghost" size="icon-sm" aria-label="Delete this conversation" onClick={onDelete}><Trash2 /></Button>}>
      <div role="log" aria-label="Conversation" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto outline-none"><div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-4 px-5 py-5">
        <Loader loaded={data}>{(d) => <>
          {d.cut ? <p className="text-center text-xs text-muted-foreground">Only the newest part of this conversation is kept here. The computer has all of it.</p> : null}
          {d.id === 'notes' ? <pre className="whitespace-pre-wrap break-words font-sans text-sm">{d.text}</pre> : d.entries.map((e, i) => <Part key={i} e={e} live={false} />)}
        </>}</Loader>
      </div></div>
      {row.id === 'notes' ? null : <div className="flex flex-wrap items-center gap-2 border-t bg-card px-5 py-3 text-xs text-muted-foreground"><span className="min-w-40 flex-1">To carry it on, run this in the project on any computer of yours: <code className="font-mono text-foreground">{command}</code></span>
        <Button size="sm" variant="outline" onClick={async () => { await navigator.clipboard.writeText(command); toast.success('Copied the command'); }}><Copy />Copy</Button></div>}
    </SidePanel>
  );
}

export function ConversationsPage() {
  const data = useApi<{ conversations: Row[] }>('my-conversations');
  const [open, setOpen] = useState<Row>(), [removing, setRemoving] = useState<Row>();
  return (
    <>
      <PageHeader icon={Bot} title="Agents" description="Your conversations with coding agents, from every computer you connected. Only you see them here." />
      <Loader loaded={data}>{({ conversations }) => conversations.length ? <Card className="overflow-hidden"><Listed items={conversations} text={(c) => `${c.title} ${c.computer} ${c.workspace} ${c.provider}`} label="conversations" size={10} filter={{ label: 'Computer', of: (c) => c.computer }}>{(some) => <ul className="divide-y">{some.map((c) => (
        <li key={c.key} className="flex items-center gap-3 px-5 py-3">
          <button type="button" className="min-w-0 flex-1 text-left outline-none focus-visible:underline" onClick={() => setOpen(c)}>
            <span className="block truncate text-sm font-medium">{c.title}</span>
            <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"><Laptop className="size-3.5" aria-hidden />{c.computer} · {c.workspace}{c.provider ? ` · ${c.provider}` : ''}{c.at ? ` · ${when(c.at)}` : ''}</span></button>
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${c.title}`} onClick={() => setRemoving(c)}><Trash2 /></Button>
        </li>))}</ul>}</Listed></Card>
        : <Card><EmptyState icon={Bot} title="No conversation is kept here yet">Connect your computer on the Server page. While OneCrew OS runs there, your agent conversations are kept here for you alone, and what you did offline follows when you are online again.</EmptyState></Card>}</Loader>
      {open ? <Conversation key={open.key} row={open} onClose={() => setOpen(undefined)} onDelete={() => setRemoving(open)} /> : null}
      {removing ? <Confirm title="Delete it from the server?" body={`"${removing.title}" is removed from this server. ${removing.computer} still has it, and sends it again if you continue it there; delete it there to be rid of it everywhere.`} button="Delete" destructive
        onConfirm={async () => { const ok = await perform(() => act('conversation-delete', { key: removing.key, confirm: true }), data.reload); if (ok) setOpen(undefined); return ok; }} onClose={() => setRemoving(undefined)} /> : null}
    </>
  );
}
