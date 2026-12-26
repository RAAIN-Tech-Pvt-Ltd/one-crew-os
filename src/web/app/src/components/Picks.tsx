// One choice of a few that changes what a page shows, such as Open or Done. Arrow keys move through it as through any
// set of radio buttons.
import type { KeyboardEvent, ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export function Picks<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: readonly { value: T; label: ReactNode }[]; onChange: (v: T) => void; className?: string }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const at = (options.findIndex((o) => o.value === value) + by + options.length) % options.length;
    onChange(options[at]!.value);
    e.currentTarget.querySelectorAll('button')[at]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={move} className={cn('inline-flex min-h-9 max-w-full flex-wrap items-center rounded-lg bg-muted p-1 text-muted-foreground', className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}
          className={cn('inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-all', o.value === value && 'bg-card text-foreground shadow-xs')}>{o.label}</button>
      ))}
    </div>
  );
}
