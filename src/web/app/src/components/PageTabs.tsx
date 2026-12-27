// The parts of a page, one at a time. The part shown is in the page's address, so a link leads to it and Back works. A
// part may have parts of its own under another name in the address: those are a list down the left, which scrolls.
import type { ReactNode } from 'react';
import { setQuery, useLocation } from '../router.ts';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/misc.tsx';

export interface PageTab { id: string; label: ReactNode; /** Left out while false. */ show?: boolean; content: () => ReactNode }
export function PageTabs({ tabs, param = 'tab', label, small }: { tabs: readonly PageTab[]; param?: string; label: string; small?: boolean }) {
  const { query } = useLocation(), shown = tabs.filter((t) => t.show !== false), first = shown[0]?.id ?? '', wanted = query.get(param) ?? '';
  const at = shown.some((t) => t.id === wanted) ? wanted : first;
  if (shown.length < 2) return <div className="grid gap-4">{shown[0]?.content()}</div>;
  return (
    <Tabs value={at} {...(small ? { orientation: 'vertical' as const, className: 'grid gap-4 @3xl:grid-cols-[13rem_minmax(0,1fr)] @3xl:items-start' } : {})} onValueChange={(v) => { if (param === 'tab') setQuery('part', ''); setQuery(param, v === first ? '' : v); }}>
      <TabsList aria-label={label} className={small ? 'flex h-auto max-h-48 max-w-full flex-col items-stretch justify-start gap-0.5 overflow-y-auto bg-transparent p-0 @3xl:sticky @3xl:top-0 @3xl:max-h-[calc(100dvh-10rem)] @3xl:border-r @3xl:pr-3' : 'mb-5 h-auto min-h-9 max-w-full flex-wrap justify-start'}>{shown.map((t) => <TabsTrigger key={t.id} value={t.id} className={small ? 'h-auto min-h-9 shrink-0 justify-start whitespace-normal text-left data-[state=active]:bg-muted data-[state=active]:text-primary data-[state=active]:shadow-none' : undefined}>{t.label}</TabsTrigger>)}</TabsList>
      <TabsContent value={at} className="grid min-w-0 gap-4">{shown.find((t) => t.id === at)?.content()}</TabsContent>
    </Tabs>
  );
}
