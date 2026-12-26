import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.ts';

export const badgeVariants = cva('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3', {
  variants: {
    variant: {
      default: 'border-transparent bg-primary/10 text-[color-mix(in_oklch,var(--primary)_85%,var(--foreground))]',
      secondary: 'border-transparent bg-secondary text-secondary-foreground',
      outline: 'text-foreground',
      destructive: 'border-transparent bg-destructive/12 text-destructive',
      warning: 'border-transparent bg-warning/15 text-warning',
      success: 'border-transparent bg-success/12 text-success',
      info: 'border-transparent bg-info/12 text-info',
    },
  },
  defaultVariants: { variant: 'secondary' },
});

export function Badge({ className, variant, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export type Tone = NonNullable<VariantProps<typeof badgeVariants>['variant']>;
/** The badge colour for a severity, outcome or state word the API returns. */
export function toneOf(word: string): Tone {
  if (['critical', 'high', 'failed', 'refused', 'rejected', 'error', 'needs'].includes(word)) return 'destructive';
  if (['medium', 'warn', 'stale', 'pending', 'waiting', 'proposed', 'in progress', 'unverified', 'behind'].includes(word)) return 'warning';
  if (['ok', 'on', 'done', 'approved', 'active', 'connected', 'running', 'passed', 'clean'].includes(word)) return 'success';
  if (['low', 'info', 'unread', 'open'].includes(word)) return 'info';
  return 'secondary';
}
