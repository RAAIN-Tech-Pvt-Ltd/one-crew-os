// The parts of a page, one at a time. The part shown is in the page's address, so a link leads to it and Back works. A
// part may have parts of its own under another name in the address.
import type { ReactNode } from 'react';
import { setQuery, useLocation } from '../router.ts';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/misc.tsx';

export interface PageTab { id: string; label: ReactNode; /** Left out while false. */ show?: boolean; content: () => ReactNode }
export function PageTabs({ tabs, param = 'tab', label, small }: { tabs: readonly PageTab[]; param?: string; label: string; small?: boolean }) {
  const { query } = useLocation(), shown = tabs.filter((t) => t.show !== false), first = shown[0]?.id ?? '', wanted = query.get(param) ?? '';
  const at = shown.some((t) => t.id === wanted) ? wanted : first;
  if (shown.length < 2) return <div className="grid gap-4">{shown[0]?.content()}</div>;
  return (
    <Tabs value={at} onValueChange={(v) => { if (param === 'tab') setQuery('part', ''); setQuery(param, v === first ? '' : v); }}>
      <TabsList aria-label={label} className={small ? 'mb-4 h-auto min-h-9 max-w-full flex-wrap justify-start gap-y-1.5 bg-transparent p-0' : 'mb-5 h-auto min-h-9 max-w-full flex-wrap justify-start'}>{shown.map((t) => <TabsTrigger key={t.id} value={t.id} className={small ? 'border data-[state=active]:border-primary data-[state=active]:text-primary mr-1.5' : undefined}>{t.label}</TabsTrigger>)}</TabsList>
      <TabsContent value={at} className="grid gap-4">{shown.find((t) => t.id === at)?.content()}</TabsContent>
    </Tabs>
  );
}
