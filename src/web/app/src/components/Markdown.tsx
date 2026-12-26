// What an agent wrote, drawn as headings, lists, tables and code. HTML in it is shown as text, never run, and pictures
// are shown as links, so reading an answer asks nothing of another site.
import { memo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from './ui/button.tsx';

export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  return <Button variant="ghost" size="icon-sm" className={className} aria-label={done ? 'Copied' : label} onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? <Check /> : <Copy />}</Button>;
}

const textOf = (n: ReactNode): string => (typeof n === 'string' ? n : typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' && 'props' in n ? textOf((n.props as { children?: ReactNode }).children) : '');
const languageOf = (n: ReactNode): string => { const c = n && typeof n === 'object' && 'props' in n ? String((n.props as { className?: string }).className ?? '') : ''; return /language-([\w+-]+)/.exec(c)?.[1] ?? ''; };

const PARTS: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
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

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="prose-agent"><ReactMarkdown remarkPlugins={[remarkGfm]} components={PARTS}>{text}</ReactMarkdown></div>;
});
