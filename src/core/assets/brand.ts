/**
 * A starter identity from a name, a line of text and a colour: logo, lockups, icons, social images, colour tokens and
 * a usage guide, all as SVG. Letters are drawn as paths, so nothing depends on installed fonts and the same input gives
 * the same files. It is a sound starting point, not a trademark search or a designer's judgement.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface BrandInput {
  name: string;
  tagline: string;
  color: string;
  /** Short statements for the video, in the user's words. */
  points: string[];
  /** What the mark shows. Without one it is the initials. */
  symbol?: SymbolId;
}

export const SYMBOLS = {
  lanes: 'one prompt, several things running, each with its state',
  hub: 'one at the centre, a crew around them',
  deck: 'several panels on one screen, a prompt underneath',
  loop: 'a cycle that goes round through one operator',
  initials: 'the first letters of the name',
} as const;

export type SymbolId = keyof typeof SYMBOLS;

/** Strokes on a 100 x 100 tile. `ink` draws the shape; `ok` and `busy` mark states. */
function symbol(id: Exclude<SymbolId, 'initials'>, ink: string, ok: string, busy: string): string {
  const line = (d: string, color: string, width: number, opacity = 1) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;
  const dot = (x: number, y: number, r: number, color: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
  if (id === 'lanes') {
    return line('M17 34 L33 50 L17 66', ink, 9) + line('M46 28 H72 M46 50 H64 M46 72 H72', ink, 9) + dot(84, 28, 5.5, ok) + dot(76, 50, 5.5, busy) + dot(84, 72, 5.5, ok);
  }
  const ring: [number, number][] = [[50, 19], [79.5, 40.4], [68.2, 75.1], [31.8, 75.1], [20.5, 40.4]];
  if (id === 'hub') return line(ring.map(([x, y]) => `M50 50 L${x} ${y}`).join(' '), ink, 4.5, 0.65) + dot(50, 50, 14, ink) + ring.map(([x, y]) => dot(x, y, 8, ok)).join('');
  if (id === 'deck') {
    const panel = (x: number, y: number, w: number, h: number, opacity: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${ink}" opacity="${opacity}"/>`;
    return panel(16, 18, 31, 25, 1) + panel(53, 18, 31, 25, 0.75) + panel(16, 49, 68, 33, 0.28) + line('M27 58 L36 65.5 L27 73', ok, 6) + line('M45 73 H62', ink, 6);
  }
  return line('M57.2 17.8 A33 33 0 0 1 82.2 42.8', ink, 9) + line('M82.2 57.2 A33 33 0 0 1 57.2 82.2', ink, 9, 0.7) + line('M42.8 82.2 A33 33 0 0 1 17.8 57.2', ink, 9, 0.45) + line('M17.8 42.8 A33 33 0 0 1 42.8 17.8', ok, 9) + line('M43 38 L57 50 L43 62', ink, 8);
}

// ---- letters, on a 10 x 14 grid, drawn as strokes --------------------------------------------------------------------

const G: Record<string, [number, string]> = {
  A: [10, 'M0 14 L5 0 L10 14 M2 9 H8'], B: [9, 'M0 0 V14 H5 C10 14 10 7 5 7 H0 M5 7 C9 7 9 0 5 0 H0'], C: [10, 'M10 3 C7 -1 0 -1 0 7 C0 15 7 15 10 11'],
  D: [10, 'M0 0 V14 H3 C12 14 12 0 3 0 H0'], E: [8, 'M8 0 H0 V14 H8 M0 7 H6'], F: [8, 'M8 0 H0 V14 M0 7 H6'],
  G: [10, 'M10 3 C7 -1 0 -1 0 7 C0 15 8 15 10 11 V8 H6'], H: [10, 'M0 0 V14 M10 0 V14 M0 7 H10'], I: [2, 'M1 0 V14'],
  J: [8, 'M8 0 V10 C8 15 0 15 0 10'], K: [9, 'M0 0 V14 M9 0 L0 8 M3 6 L9 14'], L: [8, 'M0 0 V14 H8'],
  M: [12, 'M0 14 V0 L6 8 L12 0 V14'], N: [10, 'M0 14 V0 L10 14 V0'], O: [11, 'M5.5 0 C-1.8 0 -1.8 14 5.5 14 C12.8 14 12.8 0 5.5 0 Z'],
  P: [9, 'M0 14 V0 H5 C10 0 10 8 5 8 H0'], Q: [11, 'M5.5 0 C-1.8 0 -1.8 14 5.5 14 C12.8 14 12.8 0 5.5 0 Z M7 10 L11 15'],
  R: [9, 'M0 14 V0 H5 C10 0 10 8 5 8 H0 M5 8 L9 14'], S: [9, 'M9 2 C6 -1 0 0 0 4 C0 8 9 6 9 10 C9 15 2 15 0 12'], T: [10, 'M0 0 H10 M5 0 V14'],
  U: [10, 'M0 0 V9 C0 16 10 16 10 9 V0'], V: [10, 'M0 0 L5 14 L10 0'], W: [14, 'M0 0 L3.5 14 L7 3 L10.5 14 L14 0'],
  X: [9, 'M0 0 L9 14 M9 0 L0 14'], Y: [10, 'M0 0 L5 7 L10 0 M5 7 V14'], Z: [9, 'M0 0 H9 L0 14 H9'],
  0: [9, 'M4.5 0 C-1.5 0 -1.5 14 4.5 14 C10.5 14 10.5 0 4.5 0 Z'], 1: [5, 'M0 3 L4 0 V14'], 2: [9, 'M0 3 C2 -1 9 -1 9 4 C9 7 0 14 0 14 H9'],
  3: [9, 'M0 2 C3 -1 9 0 9 3.5 C9 7 4 7 3 7 C5 7 9 7 9 10.5 C9 15 2 15 0 12'], 4: [10, 'M7 14 V0 L0 10 H10'], 5: [9, 'M8 0 H1 L0 7 C3 5 9 5 9 9.5 C9 15 2 15 0 12'],
  6: [9, 'M8 1 C3 -1 0 3 0 9 C0 16 9 16 9 10 C9 5 2 5 0 9'], 7: [9, 'M0 0 H9 L3 14'], 8: [9, 'M4.5 0 C0 0 0 6.5 4.5 6.5 C9 6.5 9 0 4.5 0 Z M4.5 6.5 C-1 6.5 -1 14 4.5 14 C10 14 10 6.5 4.5 6.5 Z'],
  9: [9, 'M9 5 C7 9 0 9 0 4.5 C0 -1 9 -1 9 5 C9 11 6 15 1 13'], '.': [2, 'M1 13.4 V14'], ',': [2, 'M1 13 L0 16'], '-': [6, 'M0 8 H6'], '&': [10, 'M10 14 L2 5 C0 2 2 0 4 0 C7 0 8 4 4 6 C-1 8 -1 14 4 14 C7 14 9 11 10 8'],
  "'": [2, 'M1 0 V3'], ':': [2, 'M1 4 V4.6 M1 12 V12.6'], '/': [7, 'M7 0 L0 14'], '+': [8, 'M0 8 H8 M4 4 V12'], '!': [2, 'M1 0 V9 M1 13.4 V14'], '?': [8, 'M0 3 C2 -1 8 -1 8 3 C8 6 4 6 4 9 M4 13.4 V14'],
};

const SPACE = 6;
const GAP = 3;

/** Width of a line of text in grid units. */
export function measure(text: string): number {
  return [...text.toUpperCase()].reduce((w, c) => w + (G[c]?.[0] ?? SPACE) + GAP, -GAP);
}

/** The strokes of a line of text, `height` pixels tall, starting at x,y. */
export function words(text: string, x: number, y: number, height: number, color: string, weight = 2): string {
  const s = height / 14;
  let at = 0;
  const parts: string[] = [];
  for (const c of text.toUpperCase()) {
    const g = G[c];
    if (g) parts.push(`<path transform="translate(${n(x + at * s)} ${n(y)}) scale(${n(s)})" d="${g[1]}"/>`);
    at += (g?.[0] ?? SPACE) + GAP;
  }
  return `<g fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round">${parts.join('')}</g>`;
}

const n = (v: number): string => Number(v.toFixed(3)).toString();
const xml = (t: string): string => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

// ---- colour ----------------------------------------------------------------------------------------------------------

const hex = (c: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) throw new Error(`a colour is six hex digits, like #0e7490 (got '${c}')`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
};
const toHex = (v: number[]): string => '#' + v.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
const mix = (a: string, b: string, t: number): string => toHex(hex(a).map((v, i) => v + (hex(b)[i]! - v) * t));
const luminance = (c: string): number => {
  const [r, g, b] = hex(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

export interface Palette {
  primary: string;
  primaryDark: string;
  accent: string;
  ink: string;
  field: string;
  paper: string;
}

export function palette(color: string): Palette {
  const primary = toHex(hex(color));
  const field = mix(primary, '#050a14', 0.86);
  let accent = mix(primary, '#ffffff', 0.45);
  // The accent has to be readable on the dark field.
  for (let i = 0; i < 6 && contrast(accent, field) < 4.5; i++) accent = mix(accent, '#ffffff', 0.25);
  return { primary, primaryDark: mix(primary, '#000000', 0.25), accent, ink: mix(primary, '#0b1220', 0.88), field, paper: '#ffffff' };
}

export const initials = (name: string): string => {
  const parts = name.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts.slice(0, 2).map((p) => p[0]!) : [parts[0]?.[0] ?? 'A'];
  return letters.join('').toUpperCase();
};

// ---- marks and compositions -------------------------------------------------------------------------------------------

export type Variant = 'color' | 'on-dark' | 'black' | 'white';

/** A 100 x 100 tile with the chosen symbol, or the initials and three strokes that read as "work in order". */
export function mark(input: BrandInput, p: Palette, variant: Variant, id = 'm'): string {
  const letters = initials(input.name);
  const tile = variant === 'color' ? `url(#${id})` : variant === 'on-dark' ? p.accent : variant === 'black' ? '#000000' : '#ffffff';
  const ink = variant === 'color' ? '#ffffff' : variant === 'on-dark' ? p.field : variant === 'black' ? '#ffffff' : '#000000';
  const height = letters.length > 1 ? 34 : 46;
  const width = (measure(letters) * height) / 14;
  const grad = variant === 'color' ? `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.primary}"/><stop offset="1" stop-color="${p.primaryDark}"/></linearGradient></defs>` : '';
  if (input.symbol && input.symbol !== 'initials') {
    // State colours only where there is colour; one-colour variants stay one colour.
    const [good, busy] = variant === 'color' ? ['#5eead4', '#fbbf24'] : [ink, ink];
    return `${grad}<rect width="100" height="100" rx="22" fill="${tile}"/>${symbol(input.symbol, ink, good, busy)}`;
  }
  return `${grad}<rect width="100" height="100" rx="22" fill="${tile}"/>${words(letters, 50 - width / 2, 50 - height / 2 - 6, height, ink, 2.4)}<g stroke="${ink}" stroke-width="5" stroke-linecap="round"><path d="M28 79 H40"/><path d="M47 79 H59" opacity="0.7"/><path d="M66 79 H72" opacity="0.45"/></g>`;
}

const svg = (w: number, h: number, body: string, title: string): string => `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}" height="${n(h)}" viewBox="0 0 ${n(w)} ${n(h)}" role="img" aria-label="${xml(title)}"><title>${xml(title)}</title>${body}</svg>\n`;

/** Breaks text into lines that fit `max` pixels at the given letter height. */
export function wrap(text: string, height: number, max: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (measure(`${last} ${word}`) * height) / 14 <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

const fit = (text: string, height: number, max: number): number => Math.min(height, (max * 14) / Math.max(1, measure(text)));

function lockup(input: BrandInput, p: Palette, onDark: boolean, stacked: boolean): string {
  const color = onDark ? '#ffffff' : p.ink;
  const m = (x: number, y: number, size: number) => `<g transform="translate(${n(x)} ${n(y)}) scale(${n(size / 100)})">${mark(input, p, onDark ? 'on-dark' : 'color', 'l')}</g>`;
  if (stacked) {
    const h = 34;
    const w = Math.max(220, (measure(input.name) * h) / 14 + 40);
    return svg(w, 214, m(w / 2 - 64, 8, 128) + words(input.name, w / 2 - (measure(input.name) * h) / 28, 158, h, color, 2.1), input.name);
  }
  const h = 42;
  const w = 132 + (measure(input.name) * h) / 14 + 20;
  return svg(w, 116, m(8, 8, 100) + words(input.name, 132, 37, h, color, 2.1), input.name);
}

function banner(input: BrandInput, p: Palette, w: number, h: number): string {
  const size = Math.min(h * 0.34, 190);
  const left = w * 0.08;
  const room = w - left * 2;
  const nameH = fit(input.name, h * 0.13, room);
  // One line when a modest reduction allows it: a single word alone on a second line looks like a mistake.
  const oneLine = fit(input.tagline, h * 0.052, room);
  const tagH = oneLine >= h * 0.038 ? oneLine : h * 0.052;
  const lines = wrap(input.tagline, tagH, room).slice(0, 3);
  const top = h / 2 - (size + nameH + lines.length * tagH * 1.9 + h * 0.11) / 2;
  const glow = `<defs><radialGradient id="g" cx="0.82" cy="0.15" r="0.9"><stop offset="0" stop-color="${p.primary}" stop-opacity="0.55"/><stop offset="1" stop-color="${p.field}" stop-opacity="0"/></radialGradient></defs>`;
  const body = `${glow}<rect width="${w}" height="${h}" fill="${p.field}"/><rect width="${w}" height="${h}" fill="url(#g)"/>`
    + `<g transform="translate(${n(left)} ${n(top)}) scale(${n(size / 100)})">${mark(input, p, 'color', 'b')}</g>`
    + words(input.name, left, top + size + h * 0.06, nameH, '#ffffff', 2.1)
    + lines.map((line, i) => words(line, left, top + size + h * 0.11 + nameH + i * tagH * 1.9, tagH, p.accent, 1.8)).join('');
  return svg(w, h, body, `${input.name}: ${input.tagline}`);
}

/** A card for one post: the brand's banner with the post's words in place of its tagline. */
export const postCard = (input: BrandInput, text: string, w: number, h: number): string => banner({ ...input, tagline: text }, palette(input.color), w, h);

export const SOCIAL: [string, number, number][] = [['social-card', 1200, 630], ['x-header', 1500, 500], ['linkedin-banner', 1584, 396]];

/** Every file of the kit, relative to its folder. */
export function kitFiles(input: BrandInput): Map<string, string> {
  if (!input.name.trim()) throw new Error('the brand needs a name');
  if (input.symbol && !(input.symbol in SYMBOLS)) throw new Error(`symbols: ${Object.keys(SYMBOLS).join(', ')}`);
  const p = palette(input.color);
  const files = new Map<string, string>();
  for (const v of ['color', 'on-dark', 'black', 'white'] as Variant[]) {
    files.set(`logo/logo${v === 'color' ? '' : `-${v}`}.svg`, svg(100, 100, mark(input, p, v), input.name));
  }
  for (const stacked of [false, true]) {
    for (const dark of [false, true]) files.set(`lockup/lockup-${stacked ? 'stacked' : 'horizontal'}${dark ? '-on-dark' : ''}.svg`, lockup(input, p, dark, stacked));
  }
  files.set('favicon/favicon.svg', svg(100, 100, mark(input, p, 'color', 'f'), input.name));
  files.set('app-icon/app-icon.svg', svg(1024, 1024, `<rect width="1024" height="1024" fill="${p.field}"/><g transform="translate(152 152) scale(7.2)">${mark(input, p, 'color', 'a')}</g>`, input.name));
  files.set('social/avatar.svg', svg(400, 400, `<g transform="scale(4)">${mark(input, p, 'color', 'v')}</g>`, input.name));
  for (const [name, w, h] of SOCIAL) files.set(`social/${name}.svg`, banner(input, p, w, h));
  files.set('colors/colors.json', JSON.stringify(p, null, 2) + '\n');
  files.set('colors/colors.css', `:root {\n${Object.entries(p).map(([k, v]) => `  --brand-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${v};`).join('\n')}\n}\n`);
  files.set('brand.json', JSON.stringify(input, null, 2) + '\n');
  files.set('README.md', guide(input, p));
  files.set('index.html', `<!doctype html><meta charset="utf-8"><title>${xml(input.name)} brand kit</title><style>body{font:15px system-ui;margin:24px;background:#e5e7eb}figure{display:inline-block;margin:10px;padding:14px;background:#fff;border-radius:10px;vertical-align:top}figure.dark{background:${p.field};color:#fff}img{max-width:420px;max-height:220px;display:block}</style><h1>${xml(input.name)}</h1>\n${[...files.keys()].filter((f) => f.endsWith('.svg')).map((f) => `<figure class="${/on-dark|white/.test(f) ? 'dark' : ''}"><img src="${f}" alt=""><figcaption>${f}</figcaption></figure>`).join('\n')}\n`);
  return files;
}

function guide(input: BrandInput, p: Palette): string {
  return `# ${input.name}: brand kit\n\nGenerated by \`onecrew assets init\`. Change \`brand.json\` and run \`onecrew assets update\`; files you edited are kept.\nOpen \`index.html\` to see everything.\n\n| You need | Use |\n| --- | --- |\n| logo beside live text on a site | \`logo/logo.svg\`, \`logo/logo-on-dark.svg\` |\n| logo with the name, for documents and slides | \`lockup/\` |\n| browser tab | \`favicon/favicon.svg\` |\n| app icon | \`app-icon/app-icon.svg\` |\n| link preview and profile images | \`social/\` |\n| PNG and ICO | run \`onecrew assets export\` |\n| a short video | run \`onecrew assets video\` |\n\n| Colour | Value |\n| --- | --- |\n${Object.entries(p).map(([k, v]) => `| ${k} | \`${v}\` |`).join('\n')}\n\nText on the field colour: white (${contrast('#ffffff', p.field).toFixed(1)}:1) and accent (${contrast(p.accent, p.field).toFixed(1)}:1).\n\nNot done for you: a trademark or name search, and a designer's review.\n`;
}

const sha = (t: string): string => createHash('sha256').update(t.replace(/\r\n/g, '\n')).digest('hex');

/** Writes the kit. A file you changed since it was written is never overwritten. */
export function writeKit(dir: string, input: BrandInput): { written: string[]; kept: string[] } {
  const lockPath = join(dir, '.generated.json');
  const lock = existsSync(lockPath) ? (JSON.parse(readFileSync(lockPath, 'utf8')) as Record<string, string>) : {};
  const out = { written: [] as string[], kept: [] as string[] };
  for (const [name, content] of kitFiles(input)) {
    const path = join(dir, name);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    // brand.json is the input: it is yours once written.
    if (current !== null && sha(current) !== lock[name] && sha(current) !== sha(content)) { out.kept.push(name); continue; }
    if (current === null || sha(current) !== sha(content)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      out.written.push(name);
    }
    lock[name] = sha(content);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  return out;
}

/** A page showing every symbol, large, at favicon sizes and beside the name, for choosing by eye. */
export function conceptSheet(input: BrandInput): string {
  const p = palette(input.color);
  const tile = (id: SymbolId, size: number) => `<svg width="${size}" height="${size}" viewBox="0 0 100 100">${mark({ ...input, symbol: id }, p, 'color', `c-${id}-${size}`)}</svg>`;
  const cards = (Object.keys(SYMBOLS) as SymbolId[]).map((id) => `<section><div class="top">${tile(id, 140)}<div><h2>${id}</h2><p>${SYMBOLS[id]}</p>${tile(id, 48)} ${tile(id, 32)} ${tile(id, 16)}</div></div><div class="name">${tile(id, 52)}<b>${xml(input.name)}</b></div></section>`).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>${xml(input.name)}: choose a symbol</title><style>body{margin:20px;background:#eef2f6;font:15px system-ui;display:grid;grid-template-columns:repeat(auto-fill,minmax(480px,1fr));gap:20px}section{background:#fff;border-radius:14px;padding:22px}.top{display:flex;gap:22px;align-items:center}h2{margin:0}.name{display:flex;gap:14px;align-items:center;margin-top:18px;background:${p.field};color:#fff;border-radius:10px;padding:16px;font-size:26px}</style>\n${cards}\n`;
}
