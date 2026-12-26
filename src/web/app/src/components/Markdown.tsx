// What an agent wrote, drawn as headings, lists, tables and code. HTML in it is shown as text, never run, and pictures
// are shown as links, so reading an answer asks nothing of another site.
import { memo, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from './Link.tsx';
import { Button } from './ui/button.tsx';

export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  return <Button variant="ghost" size="icon-sm" className={className} aria-label={done ? 'Copied' : label} onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? <Check /> : <Copy />}</Button>;
}

const textOf = (n: ReactNode): string => (typeof n === 'string' ? n : typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' && 'props' in n ? textOf((n.props as { children?: ReactNode }).children) : '');
const languageOf = (n: ReactNode): string => { const c = n && typeof n === 'object' && 'props' in n ? String((n.props as { className?: string }).className ?? '') : ''; return /language-([\w+-]+)/.exec(c)?.[1] ?? ''; };

const PARTS: Components = {
  // An address an agent made up from a file's path leads nowhere from this page, so only a whole one is a link.
  a: ({ href, children }) => (/^(https?:|mailto:)/i.test(href ?? '') ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>),
  img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer noopener">{alt || 'Picture'}</a>,
  table: ({ children }) => <div className="overflow-x-auto rounded-lg border"><table>{children}</table></div>,
  pre: ({ children }) => {
    const code = textOf(children).replace(/\n$/, '');
    return (
      <div className="overflow-hidden rounded-lg border bg-muted/40">
        <div className="flex h-8 items-center border-b bg-muted/60 pl-3 pr-1 text-xs text-muted-foreground"><span className="flex-1">{languageOf(children) || 'code'}</span><CopyButton text={code} label="Copy the code" /></div>
        <pre tabIndex={0}>{children}</pre>
      </div>
    );
  },
};

export type Cites = Record<string, { ref: string; url?: string }>;
/** Numbers such as [2] or [1, 3] that name a source, made into links to it. Code is left as it is. */
const linked = (text: string, cites: Cites): string => text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(/\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g, (all, list: string) => {
  const ns = list.split(',').map((n) => n.trim());
  return ns.every((n) => cites[n]) ? ns.map((n) => `[${n}](#source-${n})`).join('') : all;
}))).join('');

export const Markdown = memo(function Markdown({ text, cites, show }: { text: string; cites?: Cites; /** Shows a source that has no address of its own. */ show?: (n: string) => void }) {
  const parts = useMemo<Components>(() => (cites ? { ...PARTS, a: ({ href, children }) => {
    const n = /^#source-(\d+)$/.exec(href ?? '')?.[1], c = n ? cites[n] : undefined;
    if (!n || !c) return /^(https?:|mailto:)/i.test(href ?? '') ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>;
    const look = 'mx-0.5 inline-flex min-w-4 items-center justify-center rounded bg-muted px-1 align-baseline text-xs font-medium text-muted-foreground no-underline', label = `Source ${n}: ${c.ref}`;
    if (c.url?.startsWith('/')) return <Link to={c.url} title={c.ref} aria-label={label} className={`${look} hover:text-primary`}>{children}</Link>;
    if (c.url) return <a href={c.url} target="_blank" rel="noreferrer noopener" title={c.ref} aria-label={label} className={`${look} hover:text-primary`}>{children}</a>;
    return show ? <button type="button" title={c.ref} aria-label={label} onClick={() => show(n)} className={`${look} cursor-pointer hover:text-primary`}>{children}</button> : <span title={c.ref} role="note" aria-label={label} className={look}>{children}</span>;
  } } : PARTS), [cites, show]);
  return <div className="prose-agent"><ReactMarkdown remarkPlugins={[remarkGfm]} components={parts}>{cites ? linked(text, cites) : text}</ReactMarkdown></div>;
});
