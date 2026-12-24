/**
 * Reports over usage rows: a plain-text table for the terminal and one self-contained HTML page (inline SVG, no
 * scripts, no network, no external assets) that opens from a file, a folder sync or a static host.
 */
import type { Row } from './aggregate.ts';

const fmt = new Intl.NumberFormat('en-US');
const usd = (n: number): string => `$${n.toFixed(n >= 100 ? 0 : 2)}`;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

/** Cost cell that keeps certainty visible: reported and estimated are shown apart, unknown is counted. */
export function costCell(r: Row): string {
  const parts: string[] = [];
  if (r.costReported > 0) parts.push(`${usd(r.costReported)} reported`);
  if (r.costEstimated > 0) parts.push(`${usd(r.costEstimated)} est.`);
  if (r.costUnknownRecords > 0) parts.push(`${fmt.format(r.costUnknownRecords)} unpriced`);
  return parts.join(' + ') || '-';
}

export function textTable(rows: Row[], by: string[]): string {
  const head = [...by, 'records', 'tokens', 'cost'];
  const body = rows.map((r) => [...r.key, fmt.format(r.records), fmt.format(r.totalTokens), costCell(r)]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => (b[i] ?? '').length)));
  const line = (cells: string[]): string =>
    cells.map((c, i) => (i < by.length ? c.padEnd(width[i] ?? 0) : c.padStart(width[i] ?? 0))).join('  ');
  return [line(head), line(width.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
}

const PALETTE = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#dc2626', '#0891b2', '#65a30d', '#be185d'];

/** Horizontal bars of total tokens per row. Labels are escaped; sizes come from numbers only. */
export function barChart(rows: Row[], title: string, limit = 12): string {
  const top = rows.slice(0, limit);
  const max = Math.max(1, ...top.map((r) => r.totalTokens));
  const rowHeight = 28;
  const labelWidth = 190;
  const width = 720;
  const bars = top
    .map((r, i) => {
      const len = Math.max(1, Math.round(((width - labelWidth - 110) * r.totalTokens) / max));
      const y = i * rowHeight + 8;
      return (
        `<text x="0" y="${y + 15}" font-size="13">${escapeHtml(r.key.join(' / ').slice(0, 28))}</text>` +
        `<rect x="${labelWidth}" y="${y}" width="${len}" height="18" rx="3" fill="${PALETTE[i % PALETTE.length]}"/>` +
        `<text x="${labelWidth + len + 6}" y="${y + 14}" font-size="12">${escapeHtml(fmt.format(r.totalTokens))}</text>`
      );
    })
    .join('');
  const label = escapeHtml(title);
  return `<figure><figcaption>${label}</figcaption><svg role="img" aria-label="${label}" viewBox="0 0 ${width} ${top.length * rowHeight + 16}" width="100%">${bars}</svg></figure>`;
}

/** Tokens per time bucket as columns; the bucket label is the last key part. */
export function columnChart(rows: Row[], title: string): string {
  const last = (r: Row): string => r.key[r.key.length - 1] ?? '';
  const points = [...rows].sort((a, b) => last(a).localeCompare(last(b)));
  const max = Math.max(1, ...points.map((r) => r.totalTokens));
  const width = 720;
  const height = 180;
  const gap = 4;
  const barWidth = Math.max(2, Math.floor((width - gap * points.length) / Math.max(1, points.length)));
  const cols = points
    .map((r, i) => {
      const h = Math.max(1, Math.round((height * r.totalTokens) / max));
      return `<rect x="${i * (barWidth + gap)}" y="${height - h}" width="${barWidth}" height="${h}" fill="#2563eb"><title>${escapeHtml(last(r))}: ${escapeHtml(fmt.format(r.totalTokens))} tokens</title></rect>`;
    })
    .join('');
  const label = escapeHtml(title);
  return `<figure><figcaption>${label}</figcaption><svg role="img" aria-label="${label}" viewBox="0 0 ${width} ${height}" width="100%">${cols}</svg></figure>`;
}

export function tableHtml(rows: Row[], by: string[]): string {
  const head = [...by, 'records', 'tokens', 'cost'].map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join('');
  const body = rows
    .map(
      (r) =>
        `<tr>${r.key.map((k) => `<th scope="row">${escapeHtml(k)}</th>`).join('')}<td>${fmt.format(r.records)}</td><td>${fmt.format(r.totalTokens)}</td><td>${escapeHtml(costCell(r))}</td></tr>`,
    )
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export interface Section {
  title: string;
  by: string[];
  rows: Row[];
  kind: 'bars' | 'columns';
}

export function dashboardHtml(title: string, sections: Section[], generatedAt: number, note?: string): string {
  const parts = sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.title)}</h2>${s.kind === 'columns' ? columnChart(s.rows, s.title) : barChart(s.rows, s.title)}${tableHtml(s.rows, s.by)}</section>`,
    )
    .join('');
  const style =
    'body{font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:860px;padding:24px;color:#111;background:#fff}' +
    'table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:right}' +
    'th[scope=row],thead th:first-child{text-align:left}figure{margin:12px 0}figcaption{font-weight:600}' +
    'footer{color:#555;font-size:13px;margin-top:24px}' +
    '@media(prefers-color-scheme:dark){body{background:#111;color:#eee}td,th{border-color:#333}footer{color:#aaa}}';
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>${style}</style></head><body><h1>${escapeHtml(title)}</h1>` +
    `${note ? `<p>${escapeHtml(note)}</p>` : ''}${parts}` +
    `<footer>Generated ${escapeHtml(new Date(generatedAt).toISOString())}. Reported cost comes from the provider; est. is computed from a price table; unpriced records have no cost.</footer></body></html>`
  );
}
