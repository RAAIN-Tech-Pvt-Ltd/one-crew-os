// A titled part of a page with its action, and the plain list most of them hold.
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';

export const Box = ({ icon: Icon, title, about, action, children }: { icon: LucideIcon; title: string; about: string; action?: ReactNode; children?: ReactNode }) => (
  <Card>
    <CardHeader className={children ? undefined : 'pb-5'}><div className="flex flex-wrap items-start gap-3"><Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /><div className="min-w-48 flex-1"><CardTitle>{title}</CardTitle><CardDescription>{about}</CardDescription></div>{action}</div></CardHeader>
    {children ? <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3 pt-3">{children}</CardContent> : null}
  </Card>
);
export const Row = ({ name, note, children }: { name: ReactNode; note?: ReactNode; children?: ReactNode }) => (
  <li className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"><div className="min-w-0 flex-1"><p className="break-words font-medium">{name}</p>{note ? <p className="break-words text-xs text-muted-foreground">{note}</p> : null}</div>{children}</li>
);
export const Rows = ({ children }: { children: ReactNode }) => <ul className="divide-y rounded-lg border">{children}</ul>;
