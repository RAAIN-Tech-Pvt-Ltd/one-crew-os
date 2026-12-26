// Building blocks every page uses, on the shadcn/ui components.
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { CircleAlert, RotateCw, type LucideIcon } from 'lucide-react';
import { Button } from './ui/button.tsx';
import { Card } from './ui/card.tsx';
import { Skeleton } from './ui/misc.tsx';
import { cn } from '../lib/utils.ts';
import { showCompany, type Loaded } from '../api.ts';

export function PageHeader({ title, description, actions, icon: Icon }: { title: string; description?: string; actions?: ReactNode; icon?: LucideIcon }) {
  return (
    <header className="mb-6 flex flex-wrap items-end gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {Icon ? <div className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="size-5" aria-hidden /></div> : null}
        <div className="min-w-0"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{description ? <p className="mt-1 text-muted-foreground">{description}</p> : null}</div>
      </div>
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({ icon: Icon, title, children, action, className }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-16 text-center', className)}>
      <div className="grid size-12 place-items-center rounded-full bg-primary/10 text-primary"><Icon className="size-6" aria-hidden /></div>
      <div className="grid gap-1"><h2 className="text-base font-semibold">{title}</h2>{children ? <p className="max-w-sm text-muted-foreground">{children}</p> : null}</div>
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-destructive">
      <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="grid gap-2"><p className="font-medium">This page could not be read</p><p className="text-sm opacity-90">{message}</p>
        {onRetry ? <Button variant="outline" size="sm" className="w-fit" onClick={onRetry}><RotateCw />Try again</Button> : null}</div>
    </div>
  );
}

export function LoadingState({ rows = 4 }: { rows?: number }) {
  return <Card className="grid gap-3 p-5" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-4" style={{ width: `${92 - i * 14}%` }} />)}</Card>;
}

/** Shows the page's data once read, a loading state before, and the error with a retry when reading failed. */
export function Loader<T>({ loaded, children }: { loaded: Loaded<T>; children: (data: T) => ReactNode }) {
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <LoadingState />;
  return <>{children(loaded.data)}</>;
}

export function StatCard({ label, value, hint, tone, icon: Icon }: { label: string; value: ReactNode; hint?: string; tone?: 'warning' | 'destructive' | 'success'; icon?: LucideIcon }) {
  return (
    <Card className="flex flex-col gap-1 p-4">
      <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">{label}{Icon ? <Icon className="size-4" aria-hidden /> : null}</div>
      <div className={cn('text-2xl font-semibold tabular-nums tracking-tight', tone === 'warning' && 'text-warning', tone === 'destructive' && 'text-destructive', tone === 'success' && 'text-success')}>{value}</div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

export const Stats = ({ children }: { children: ReactNode }) => <div className="mb-6 grid grid-cols-2 gap-3 @3xl:grid-cols-4">{children}</div>;

/** Runs an action, says what happened, and reloads the page's data. */
export async function perform(run: () => Promise<{ said?: string; result?: string } | undefined | void>, after?: () => void): Promise<boolean> {
  try {
    const r = await run();
    toast.success((r && (r.said || r.result)) || 'Done');
    after?.();
    return true;
  } catch (e) { toast.error('Not done', { description: (e as Error).message }); return false; }
}

/** Shows the company server's pages, or this computer's. */
export const openCompany = (on: boolean, path?: string): void => { showCompany(on, path).catch((e: Error) => toast.error('Not opened', { description: e.message })); };

export const Notice = ({ tone = 'warning', children }: { tone?: 'warning' | 'info'; children: ReactNode }) => (
  <div className={cn('flex items-start gap-2 rounded-lg px-3 py-2 text-sm', tone === 'warning' ? 'bg-warning/10 text-warning' : 'bg-info/10 text-info')}><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><div>{children}</div></div>
);

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="grid gap-2"><h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>{children}</section>
);
