/**
 * The text of a document, in the parts a person would name: the headings of a Word file, every sheet of a workbook, every
 * slide, every page of a PDF. Office files are read here, with nothing installed. A PDF is read by `pdftotext`, which the
 * company server's image has and Git for Windows brings; the caller may start it as an account that opens nothing else.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzip } from './zip.ts';

export interface Part { title: string; text: string; /** The first line names the columns, so it goes with every piece cut from it. */ table?: boolean }
export type Kind = 'word' | 'sheet' | 'slides' | 'pdf' | 'text';
/** Starts a program that reads `file`; replaced on a server by one that runs it apart from everything else. */
export type Reader = (command: string, args: string[], file: string) => Promise<{ code: number; stdout: string }>;

const OFFICE = 'application/vnd.openxmlformats-officedocument.';
export function kindOf(name: string, mime: string): Kind | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (mime === `${OFFICE}wordprocessingml.document` || ext === 'docx') return 'word';
  if (mime === `${OFFICE}spreadsheetml.sheet` || ext === 'xlsx' || ext === 'xlsm') return 'sheet';
  if (mime === `${OFFICE}presentationml.presentation` || ext === 'pptx') return 'slides';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (/^text\/|^application\/(json|xml|x-yaml|yaml|csv)$/.test(mime) || /^(md|txt|csv|tsv|json|ya?ml|xml|html?)$/.test(ext)) return 'text';
  return undefined;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s: string): string => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex: string, dec: string, name: string) => {
  const n = hex ? parseInt(hex, 16) : dec ? Number(dec) : undefined;
  return n !== undefined ? (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '') : ENTITIES[name] ?? all;
});
const attr = (tag: string, name: string): string | undefined => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return m ? plain(m[1]!) : undefined; };
const xml = (parts: Map<string, Buffer>, name: string): string => parts.get(name)?.toString('utf8') ?? '';

/** The words of a run of paragraphs. `p` and `t` are the names this kind of file gives a paragraph and its text. */
function paragraphs(source: string, ns: 'w' | 'a'): { style: string; text: string }[] {
  const out: { style: string; text: string }[] = [];
  let style = '', text = '', cells: string[] | undefined, inText = false;
  const flush = (): void => { if (cells) { if (text.trim()) cells.push(`${cells.pop() ?? ''} ${text.trim()}`.trim()); } else if (text.trim()) out.push({ style, text: text.trim() }); style = ''; text = ''; };
  for (const m of source.matchAll(/<(\/?)(?:w|a):(\w+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, close, tag, rest, self, words] = m;
    if (words !== undefined) { if (inText) text += plain(words); continue; }
    if (tag === 't') inText = !close && !self;
    else if (tag === 'tab' && !close && ns === 'w' && !/w:val/.test(rest!)) text += '\t';
    else if (tag === 'br' || tag === 'cr') text += '\n';
    else if (tag === 'pStyle') style = /w:val="([^"]*)"/.exec(rest!)?.[1] ?? '';
    else if (tag === 'p' && close) flush();
    else if (tag === 'tr') { if (!close) cells = []; else if (cells) { const row = cells.map((c) => c.trim()).join(' | '); cells = undefined; if (row.replace(/[|\s]/g, '')) out.push({ style: '', text: row }); } }
    else if (tag === 'tc' && !close && cells) cells.push('');
  }
  flush();
  return out;
}

function word(file: Buffer): Part[] {
  const parts = unzip(file, (n) => n === 'word/document.xml' || n === 'word/footnotes.xml' || n === 'word/styles.xml'), out: Part[] = [];
  // A heading is known by its style, which a translated Word names in its own language and calls "heading 1" inside.
  const headings = new Set([...xml(parts, 'word/styles.xml').matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)].filter((m) => /<w:name w:val="(heading \d|title)"/i.test(m[2]!)).map((m) => m[1]!));
  let now: Part = { title: '', text: '' };
  for (const p of paragraphs(xml(parts, 'word/document.xml'), 'w')) {
    if (headings.has(p.style) || /^(heading\d|title)$/i.test(p.style)) { if (now.text || now.title) out.push(now); now = { title: p.text.slice(0, 200), text: '' }; } else now.text += `${p.text}\n`;
  }
  if (now.text || now.title) out.push(now);
  const notes = paragraphs(xml(parts, 'word/footnotes.xml'), 'w').map((p) => p.text).join('\n');
  return notes ? [...out, { title: 'Footnotes', text: notes }] : out;
}

function slides(file: Buffer): Part[] {
  const parts = unzip(file, (n) => /^ppt\/(slides|notesSlides)\/\w+\.xml$/.test(n) || /^ppt\/slides\/_rels\//.test(n)), n = (s: string): number => Number(/(\d+)\.xml$/.exec(s)![1]);
  return [...parts.keys()].filter((k) => k.startsWith('ppt/slides/slide')).sort((a, b) => n(a) - n(b)).map((k) => {
    const lines = paragraphs(xml(parts, k), 'a').map((p) => p.text), note = /notesSlides\/(\w+\.xml)/.exec(xml(parts, `ppt/slides/_rels/slide${n(k)}.xml.rels`))?.[1];
    const said = note ? paragraphs(xml(parts, `ppt/notesSlides/${note}`), 'a').map((p) => p.text).filter((t) => !/^\d+$/.test(t)).join('\n') : '';
    return { title: `Slide ${n(k)}${lines[0] ? `: ${lines[0].slice(0, 120)}` : ''}`, text: [...lines, ...(said ? [`Notes: ${said}`] : [])].join('\n') };
  });
}

const ROWS = 20_000;
/** A day as Excel counts them, written as a date; the time only when there is one. */
const day = (n: number): string => { const d = new Date(Math.round((n - 25_569) * 86_400_000)); return Number.isNaN(d.getTime()) ? String(n) : n % 1 ? d.toISOString().slice(0, 16).replace('T', ' ') : d.toISOString().slice(0, 10); };
const column = (ref: string): number => [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function sheets(file: Buffer): Part[] {
  const parts = unzip(file, (n) => /^xl\/(workbook|sharedStrings|styles)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[\w-]+\.xml$/.test(n));
  const shared = [...xml(parts, 'xl/sharedStrings.xml').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => [...(m[1] ?? '').replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => plain(t[1]!)).join(''));
  const styles = xml(parts, 'xl/styles.xml'), dated = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
  for (const m of styles.matchAll(/<numFmt\b([^>]*)\/?>/g)) if (/[ymdh]/i.test((attr(m[1]!, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))) dated.add(Number(attr(m[1]!, 'numFmtId')));
  const looks = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\b([^>]*)>/g)].map((m) => dated.has(Number(attr(m[1]!, 'numFmtId'))));
  const files = new Map([...xml(parts, 'xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)>/g)].map((m) => [attr(m[1]!, 'Id'), attr(m[1]!, 'Target')?.replace(/^\/?(xl\/)?/, 'xl/')]));
  return [...xml(parts, 'xl/workbook.xml').matchAll(/<sheet\b([^>]*)>/g)].flatMap((s) => {
    const source = xml(parts, files.get(attr(s[1]!, 'r:id')) ?? ''), rows: string[] = [];
    for (const r of source.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows.length >= ROWS) { rows.push('(more rows are not shown)'); break; }
      const cells: string[] = [];
      for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const kind = attr(c[1]!, 't'), body = c[2] ?? '', v = plain(/<v\b[^>]*>([^<]*)<\/v>/.exec(body)?.[1] ?? '');
        const value = kind === 's' ? shared[Number(v)] ?? '' : kind === 'inlineStr' ? [...body.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => plain(t[1]!)).join('') : kind === 'b' ? (v === '1' ? 'yes' : 'no') : !kind && v && looks[Number(attr(c[1]!, 's') ?? -1)] ? day(Number(v)) : v;
        const at = Math.min(column(attr(c[1]!, 'r') ?? 'A'), 500);
        while (cells.length < at) cells.push('');
        cells[at] = value.replace(/\s+/g, ' ').trim();
      }
      if (cells.some(Boolean)) rows.push(cells.join(' | '));
    }
    return rows.length ? [{ title: `Sheet ${attr(s[1]!, 'name') ?? ''}`, text: rows.join('\n'), table: true }] : [];
  });
}

const PDF_MS = 20_000, PDF_MOST = 20 * 1024 * 1024;
const here: Reader = (command, args) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }), got: Buffer[] = [];
  let size = 0;
  const timer = setTimeout(() => child.kill('SIGKILL'), PDF_MS);
  child.stdout.on('data', (d: Buffer) => { size += d.length; if (size > PDF_MOST) child.kill('SIGKILL'); else got.push(d); });
  child.on('error', (e) => { clearTimeout(timer); reject(e); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout: Buffer.concat(got).toString('utf8') }); });
});

async function pdf(file: Buffer, run: Reader): Promise<Part[]> {
  const dir = mkdtempSync(join(tmpdir(), 'onecrew-pdf-')), path = join(dir, 'in.pdf');
  try {
    writeFileSync(path, file, { mode: 0o600 });
    let r: { code: number; stdout: string };
    try { r = await run('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], path); } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') throw new Error(`reading a PDF needs pdftotext on this computer (${process.platform === 'darwin' ? 'brew install poppler' : process.platform === 'win32' ? 'it comes with Git for Windows' : 'install poppler-utils; a company server gets it with its new image'})`);
      throw e;
    }
    if (r.code !== 0) throw new Error('the PDF is locked or damaged');
    const pages = r.stdout.split('\f').map((t, i) => ({ title: `Page ${i + 1}`, text: t.replace(/[ \t]{3,}/g, '   ').replace(/\n{3,}/g, '\n\n').trim() })).filter((p) => p.text);
    if (!pages.length) throw new Error('it holds pictures of pages and no text');
    return pages;
  } finally { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); }
}

function written(name: string, text: string): Part[] {
  if (/\.(csv|tsv)$/i.test(name)) return [{ title: '', text, table: true }];
  const out: Part[] = [];
  let now: Part = { title: '', text: '' }, code = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    const h = code ? undefined : /^#{1,6}\s+(.+)/.exec(line)?.[1];
    if (h) { if (now.text.trim() || now.title) out.push(now); now = { title: h.slice(0, 200), text: '' }; } else now.text += `${line}\n`;
  }
  return [...out, now].filter((p) => p.text.trim() || p.title);
}

/** Reads a document. Throws words a person can use when it cannot. */
export async function readDocument(name: string, mime: string, file: Buffer, run: Reader = here): Promise<Part[]> {
  const kind = kindOf(name, mime);
  if (!kind) throw new Error('the text of this kind of file cannot be read');
  return kind === 'word' ? word(file) : kind === 'sheet' ? sheets(file) : kind === 'slides' ? slides(file) : kind === 'pdf' ? pdf(file, run) : written(name, file.toString('utf8').replace(/^\uFEFF/, ''));
}

/** The parts cut into pieces of about `size` characters, at the ends of lines. A piece of a table begins with its columns. */
export function pieces(parts: readonly Part[], size: number): Part[] {
  return parts.flatMap((p) => {
    if (p.text.length <= size) return [p];
    const lines = p.text.split('\n').flatMap((l) => (l.length > size ? l.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))! : [l])), head = p.table ? `${lines[0]!.slice(0, size / 3)}\n` : '', out: Part[] = [];
    let text = '';
    lines.forEach((l, i) => {
      if (text && text.length + l.length > size) { out.push({ title: p.title, text }); text = head; }
      if (!(p.table && i === 0 && text)) text += `${l}\n`;
    });
    if (text.trim()) out.push({ title: p.title, text });
    return out;
  });
}
