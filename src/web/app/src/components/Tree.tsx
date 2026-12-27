// Folders as folders: each opens to show what is in it, with something beside a name where a page has something to say.
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, FileText, Folder, FolderOpen, Search } from 'lucide-react';
import { cn } from '../lib/utils.ts';
import { Input } from './ui/input.tsx';

export interface Node { id: string; name: string; parent?: string; file?: boolean; note?: string; /** Only holds others: it opens and closes, and is not chosen itself. */ group?: boolean }
/** The folder that stands for everything, where a page offers it. */
export const ALL = '/';
const isFile = (name: string): boolean => /\.[a-z0-9]{1,5}$/i.test(name);

/** Paths such as `finance/budget.md`, with every folder on the way. */
export function fromPaths(paths: readonly string[], all?: string): Node[] {
  const out = new Map<string, Node>();
  if (all) out.set(ALL, { id: ALL, name: all });
  for (const path of paths) {
    const parts = path.split('/').filter(Boolean);
    parts.forEach((name, i) => {
      const id = parts.slice(0, i + 1).join('/'), up = i ? parts.slice(0, i).join('/') : all ? ALL : undefined;
      if (!out.has(id)) out.set(id, { id, name, ...(up ? { parent: up } : {}), ...(i === parts.length - 1 && isFile(name) ? { file: true } : {}) });
    });
  }
  return [...out.values()];
}

/** Choices whose label is their way, such as `Teams / Sales / Shared`. A step that is not a choice itself only groups. */
export function fromLabels(options: readonly { value: string; label: string }[]): Node[] {
  const at = new Map(options.map((o) => [o.label, o.value])), out = new Map<string, Node>();
  for (const o of options) {
    const parts = o.label.split(' / ');
    parts.forEach((name, i) => {
      const way = parts.slice(0, i + 1).join(' / '), up = parts.slice(0, i).join(' / '), id = at.get(way) ?? `group:${way}`;
      if (!out.has(id)) out.set(id, { id, name, ...(up ? { parent: at.get(up) ?? `group:${up}` } : {}), ...(at.has(way) ? {} : { group: true }) });
    });
  }
  return [...out.values()];
}

const SEARCHED = 12;
export function Tree({ nodes, label, value, onSelect, side, className }: { nodes: readonly Node[]; label: string; value?: string; onSelect?: (id: string) => void; side?: (n: Node) => ReactNode; className?: string }) {
  const [q, setQ] = useState(''), [turned, setTurned] = useState<Record<string, boolean>>({});
  const { byId, under } = useMemo(() => {
    const ids = new Map(nodes.map((n) => [n.id, n])), children = new Map<string, Node[]>();
    for (const n of nodes) { const up = n.parent !== undefined && ids.has(n.parent) ? n.parent : ''; children.set(up, [...(children.get(up) ?? []), n]); }
    return { byId: ids, under: children };
  }, [nodes]);
  const above = (id: string | undefined): string[] => { const out: string[] = []; for (let n = id === undefined ? undefined : byId.get(id); n?.parent !== undefined && out.length < 30; n = byId.get(n.parent)) out.push(n.parent); return out; };
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? new Set(nodes.filter((n) => words.every((w) => `${n.id} ${n.name}`.toLowerCase().includes(w))).map((n) => n.id)) : undefined;
  const seen = hits && new Set([...hits].flatMap((id) => [id, ...above(id)])), way = new Set(above(value));
  // A small tree is open; in a large one the first folders are, and the way to what is chosen.
  const isOpen = (id: string, depth: number): boolean => (seen ? true : turned[id] ?? (way.has(id) || nodes.length <= 25 || depth === 0 && (under.get('')?.length ?? 0) <= 2));
  const level = (up: string, depth: number): ReactNode => {
    const here = (under.get(up) ?? []).filter((n) => !seen || seen.has(n.id));
    return <ul className={cn('grid', depth ? 'ml-4 border-l pl-2' : '')} {...(depth ? {} : { 'aria-label': label })}>{here.map((n) => {
      const inside = (under.get(n.id)?.length ?? 0) > 0, open = inside && isOpen(n.id, depth), Icon = n.file ? FileText : open ? FolderOpen : Folder, on = value === n.id;
      const face = <><Icon className={cn('size-4 shrink-0', n.file ? 'text-muted-foreground' : 'text-primary')} aria-hidden /><span className="min-w-0 break-words text-left">{n.name}{n.note ? <span className="block text-xs font-normal text-muted-foreground">{n.note}</span> : null}</span></>;
      return <li key={n.id}>
        <div className={cn('flex flex-wrap items-center gap-1 rounded-md pr-2', on ? 'bg-primary/10' : 'hover:bg-muted/60')}>
          {inside ? <button type="button" aria-expanded={open} aria-label={`${open ? 'Close' : 'Open'} ${n.name}`} className="grid size-7 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground" onClick={() => setTurned((t) => ({ ...t, [n.id]: !open }))}><ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} aria-hidden /></button> : <span className="size-7 shrink-0" aria-hidden />}
          {onSelect ? <button type="button" aria-pressed={on} className={cn('flex min-w-32 flex-1 cursor-pointer items-center gap-2 py-1.5 text-sm', on ? 'font-medium' : '')} onClick={() => (n.group ? setTurned((t) => ({ ...t, [n.id]: !open })) : onSelect(n.id))}>{face}</button> : <span className="flex min-w-32 flex-1 items-center gap-2 py-1.5 text-sm">{face}</span>}
          {side?.(n)}
        </div>
        {open ? level(n.id, depth + 1) : null}
      </li>;
    })}</ul>;
  };
  return <div className={cn('grid gap-2', className)}>
    {nodes.length > SEARCHED ? <div className="relative"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" aria-hidden /><Input type="search" className="pl-9" placeholder="Find a folder or file" aria-label={`Find in ${label}`} value={q} onChange={(e) => setQ(e.target.value)} /></div> : null}
    {hits && !hits.size ? <p className="px-2 py-4 text-sm text-muted-foreground">Nothing has that name.</p> : level('', 0)}
  </div>;
}
