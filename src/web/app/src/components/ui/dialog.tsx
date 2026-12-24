import type { ReactNode } from 'react';
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils.ts';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({ className, children, hideClose, ...p }: D.DialogContentProps & { hideClose?: boolean }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]" />
      <D.Content className={cn('fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border bg-popover p-6 text-popover-foreground shadow-2xl', className)} {...p}>
        {children}
        {hideClose ? null : <D.Close className="absolute right-4 top-4 rounded-sm opacity-70 hover:opacity-100" aria-label="Close"><X className="size-4" /></D.Close>}
      </D.Content>
    </D.Portal>
  );
}
export const DialogHeader = ({ children }: { children: ReactNode }) => <div className="grid gap-1.5 pr-6">{children}</div>;
export const DialogTitle = ({ className, ...p }: D.DialogTitleProps) => <D.Title className={cn('text-lg font-semibold leading-tight', className)} {...p} />;
export const DialogDescription = ({ className, ...p }: D.DialogDescriptionProps) => <D.Description className={cn('text-sm text-muted-foreground', className)} {...p} />;
export const DialogFooter = ({ children }: { children: ReactNode }) => <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{children}</div>;

/** A sheet: the same dialog sliding in from the right, for one row's detail. */
export function SheetContent({ className, children, ...p }: D.DialogContentProps) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/30" />
      <D.Content className={cn('fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-md flex-col gap-4 overflow-y-auto border-l bg-popover p-6 text-popover-foreground shadow-2xl', className)} {...p}>
        {children}
        <D.Close className="absolute right-4 top-4 rounded-sm opacity-70 hover:opacity-100" aria-label="Close"><X className="size-4" /></D.Close>
      </D.Content>
    </D.Portal>
  );
}
