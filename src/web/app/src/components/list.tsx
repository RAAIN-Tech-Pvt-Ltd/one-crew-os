// A list of any length: words to search it, one choice to narrow it, and pages. Every list that can grow uses this one.
import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Input, NativeSelect } from './ui/input.tsx';

/** A list this short is read at a glance, so it is given no search. */
const SHORT = 8;

export interface Filter<T> { label: string; /** The value to narrow by. */ of: (item: T) => string; name?: (value: string) => string }
export interface Listing<T> { shown: T[]; /** Everything found, on every page. */ all: T[]; found: number; total: number; q: string; setQ: (q: string) => void; pick: string; setPick: (v: string) => void; choices: string[]; page: number; pages: number; from: number; setPage: (n: number) => void }

export function useList<T>(items: readonly T[], text: (item: T) => string, { size = 20, filter }: { size?: number; filter?: Filter<T> } = {}): Listing<T> {
  const [q, setWords] = useState(''), [pick, setChoice] = useState(''), [at, setPage] = useState(0);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const choices = filter ? [...new Set(items.map(filter.of))].filter(Boolean).sort() : [];
  // A choice that nothing has any more, after a reload, narrows nothing.
  const chosen = choices.includes(pick) ? pick : '';
  const found = items.filter((i) => (!chosen || filter!.of(i) === chosen) && (!words.length || ((t) => words.every((w) => t.includes(w)))(text(i).toLowerCase())));
  const pages = Math.max(1, Math.ceil(found.length / size)), page = Math.min(at, pages - 1), from = page * size;
  return { shown: found.slice(from, from + size), all: found, found: found.length, total: items.length, q, setQ: (v) => { setWords(v); setPage(0); }, pick: chosen, setPick: (v) => { setChoice(v); setPage(0); }, choices, page, pages, from, setPage };
}

/** The search and the choice above a list; nothing for a short one. */
export function ListBar<T>({ list, label, filter, loose, inline, children }: { list: Listing<T>; /** What the list holds, such as "runs". */ label: string; filter?: Filter<T>; loose?: boolean; /** In a bar that is already there. */ inline?: boolean; children?: ReactNode }) {
  const search = list.total > SHORT;
  if (!search && !children) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-2', inline ? '' : loose ? 'mb-4' : 'border-b p-3')}>
      {children}
      {search ? <div className="relative w-full max-w-xs"><Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" aria-hidden /><Input type="search" placeholder={`Search ${label}`} aria-label={`Search ${label}`} value={list.q} onChange={(e) => list.setQ(e.target.value)} className="pl-9" /></div> : null}
      {search && filter && list.choices.length > 1 ? <NativeSelect aria-label={filter.label} className="w-auto" value={list.pick} onChange={(e) => list.setPick(e.target.value)}><option value="">{filter.label}: all</option>{list.choices.map((c) => <option key={c} value={c}>{filter.name?.(c) ?? c}</option>)}</NativeSelect> : null}
    </div>
  );
}

/** What is shown of how many, and the way to the rest; nothing when all of it is in view. */
export function Pager<T>({ list, label, loose }: { list: Listing<T>; label: string; loose?: boolean }) {
  if (list.pages < 2) return null;
  return (
    <nav aria-label={`Pages of ${label}`} className={cn('flex items-center gap-2 text-sm text-muted-foreground', loose ? 'mt-4' : 'border-t px-4 py-2')}>
      <span className="mr-auto tabular-nums" aria-live="polite">{list.from + 1}–{list.from + list.shown.length} of {list.found}</span>
      <Button variant="ghost" size="sm" disabled={!list.page} onClick={() => list.setPage(list.page - 1)}><ChevronLeft />Previous</Button>
      <Button variant="ghost" size="sm" disabled={list.page >= list.pages - 1} onClick={() => list.setPage(list.page + 1)}>Next<ChevronRight /></Button>
    </nav>
  );
}

export function Listed<T>({ items, text, label, size, filter, loose, children }: { items: readonly T[]; text: (item: T) => string; label: string; size?: number; filter?: Filter<T>; /** Not inside a card: no lines around the search and the pages. */ loose?: boolean; children: (shown: T[]) => ReactNode }) {
  const list = useList(items, text, { ...(size ? { size } : {}), ...(filter ? { filter } : {}) });
  return (
    <>
      <ListBar list={list} label={label} loose={loose} {...(filter ? { filter } : {})} />
      {list.shown.length || !list.total ? children(list.shown) : <p className="px-5 py-8 text-center text-sm text-muted-foreground">Nothing matches. Try other words.</p>}
      <Pager list={list} label={label} loose={loose} />
    </>
  );
}
