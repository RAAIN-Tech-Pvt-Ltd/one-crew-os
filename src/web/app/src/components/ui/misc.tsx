import { useEffect, useRef, useState } from 'react';
import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import * as S from '@radix-ui/react-switch';
import * as T from '@radix-ui/react-tabs';
import * as Tip from '@radix-ui/react-tooltip';
import * as Sep from '@radix-ui/react-separator';
import { cn } from '../../lib/utils.ts';

export function Switch({ className, ...p }: S.SwitchProps) {
  return (
    <S.Root className={cn('peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-colors data-[state=checked]:bg-primary data-[state=unchecked]:bg-input disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 before:absolute before:-inset-2', className)} {...p}>
      <S.Thumb className="pointer-events-none block size-4 rounded-full bg-white shadow-sm ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0.5" />
    </S.Root>
  );
}

export const Tabs = T.Root;
export const TabsList = ({ className, ...p }: T.TabsListProps) => <T.List className={cn('inline-flex h-9 items-center rounded-lg bg-muted p-1 text-muted-foreground', className)} {...p} />;
export const TabsTrigger = ({ className, ...p }: T.TabsTriggerProps) => <T.Trigger className={cn('inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-all data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-xs cursor-pointer [&_svg]:size-4', className)} {...p} />;
export const TabsContent = ({ className, ...p }: T.TabsContentProps) => <T.Content className={cn('outline-none', className)} {...p} />;

export const TooltipProvider = Tip.Provider;
export function Tooltip({ label, children, side = 'bottom' }: { label: string; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <Tip.Root delayDuration={300}>
      <Tip.Trigger asChild>{children}</Tip.Trigger>
      <Tip.Portal><Tip.Content side={side} sideOffset={6} className="z-50 rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background shadow-md">{label}</Tip.Content></Tip.Portal>
    </Tip.Root>
  );
}

export const Separator = ({ className, ...p }: Sep.SeparatorProps) => <Sep.Root className={cn('shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px', className)} {...p} />;
export const Skeleton = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => <div className={cn('animate-pulse rounded-md bg-muted', className)} {...p} />;

export function Table({ className, ...p }: HTMLAttributes<HTMLTableElement>) {
  // Only a table that is wider than its place is a stop for the keyboard, which then scrolls it.
  const box = useRef<HTMLDivElement>(null), [wide, setWide] = useState(false);
  useEffect(() => {
    const e = box.current;
    if (!e || typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(() => setWide(e.scrollWidth > e.clientWidth));
    o.observe(e);
    return () => o.disconnect();
  }, []);
  return <div ref={box} className="relative w-full overflow-x-auto" {...(wide ? { tabIndex: 0, role: 'group', 'aria-label': 'Table, scrolls sideways' } : {})}><table className={cn('w-full caption-bottom text-sm', className)} {...p} /></div>;
}
export const THead = (p: HTMLAttributes<HTMLTableSectionElement>) => <thead className="[&_tr]:border-b" {...p} />;
export const TBody = (p: HTMLAttributes<HTMLTableSectionElement>) => <tbody className="[&_tr:last-child]:border-0" {...p} />;
export const TR = ({ className, ...p }: HTMLAttributes<HTMLTableRowElement>) => <tr className={cn('border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-accent', className)} {...p} />;
export const TH = ({ className, ...p }: ThHTMLAttributes<HTMLTableCellElement>) => <th className={cn('h-10 px-4 text-left align-middle text-xs font-medium uppercase tracking-wide text-muted-foreground whitespace-nowrap', className)} {...p} />;
export const TD = ({ className, ...p }: TdHTMLAttributes<HTMLTableCellElement>) => <td className={cn('px-4 py-3 align-middle', className)} {...p} />;
