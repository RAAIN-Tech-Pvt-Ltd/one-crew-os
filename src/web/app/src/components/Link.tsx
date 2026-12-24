// A link to a page of this app: opens it here, or in a new tab when the person asks for one.
import type { ReactNode } from 'react';
import { BASE, navigate } from '../router.ts';

export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; [k: string]: unknown }) {
  return <a href={BASE + to} className={className} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(to); }} {...rest}>{children}</a>;
}
