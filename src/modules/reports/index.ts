/**
 * Evidence reports: a client-ready report of what was delivered and how it was proven, built from git, the
 * evidence ledger (`onecrew verify`) and the work map. HTML with print styles (no scripts, no external requests),
 * PDF through a local Chrome or Chromium, and optional expiring share links on the onecrew platform.
 *
 *   onecrew reports build [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--title t] [--client name] [--out file.html] [--credit]
 *   onecrew reports pdf <file.html> [--out file.pdf]       needs Chrome/Chromium (CHROME_PATH to choose one)
 *   onecrew reports share <file.html> [--days 7]           upload to the platform; anyone with the link can read it
 *   onecrew reports shares | unshare <id>
 *
 * A report is the person's own: it names onecrew only with --credit.
 * It holds commit subjects, file counts, gate results and work item titles: never source code or diffs.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type Ctx, args, command, esc, git, out, repoRoot, table, UsageError, workDir } from '../_shared/kit.ts';
import { readLedger, verifyChain } from '../../core/evidence/ledger.ts';
import { platformMissing } from '../../core/modules/platform-address.ts';
import { readQueueFile } from '../../core/work/queue-file.ts';

interface Commit {
  hash: string;
  date: string;
  author: string;
  subject: string;
}

/** The day on this computer's clock, which is the one a person means; the UTC day is another one for some hours. */
const localDay = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The days as exact moments, so git's own idea of the time zone does not count. */
const between = (since: string, until: string): string[] => [`--since=${new Date(`${since}T00:00:00`).toISOString()}`, `--until=${new Date(`${until}T23:59:59`).toISOString()}`];
function commits(root: string, since: string, until: string): Commit[] {
  const raw = git(root, ['log', ...between(since, until), '--no-merges', '--format=%h%x1f%ad%x1f%an%x1f%s', '--date=short'], { allowFail: true });
  return raw.split('\n').filter(Boolean).map((l) => {
    const [hash, date, author, subject] = l.split('\x1f') as [string, string, string, string];
    return { hash, date, author, subject };
  });
}

function stats(root: string, since: string, until: string): { files: number; added: number; removed: number } {
  const raw = git(root, ['log', ...between(since, until), '--no-merges', '--numstat', '--format='], { allowFail: true });
  const files = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const l of raw.split('\n')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
    if (!m) continue;
    files.add(m[3]!);
    added += Number(m[1]) || 0;
    removed += Number(m[2]) || 0;
  }
  return { files: files.size, added, removed };
}

function kindOf(subject: string): string {
  const m = /^(\w+)(\([^)]*\))?!?:/.exec(subject);
  const k = m?.[1]?.toLowerCase();
  return k === 'feat' ? 'Features' : k === 'fix' ? 'Fixes' : k === 'perf' ? 'Performance' : k === 'docs' ? 'Documentation' : k === 'test' ? 'Tests' : 'Other changes';
}

function build(root: string, o: { since: string; until: string; title: string; client?: string; credit?: boolean }): string {
  const list = commits(root, o.since, o.until);
  const st = stats(root, o.since, o.until);
  const ledger = readLedger(root);
  const chain = verifyChain(ledger);
  const inRange = ledger.filter((e) => localDay(new Date(e.at)) >= o.since && localDay(new Date(e.at)) <= o.until);
  const gates = inRange.filter((e) => e.kind === 'gates');
  const approvals = inRange.filter((e) => e.kind === 'approval');
  const reviews = inRange.filter((e) => e.kind === 'review');
  const items = Object.values(readQueueFile(join(root, workDir(root), 'queue.json'))?.items ?? {});
  const done = items.filter((i) => i.status === 'done' && i.doneAt && localDay(new Date(i.doneAt)) >= o.since && localDay(new Date(i.doneAt)) <= o.until);
  const groups = new Map<string, Commit[]>();
  for (const c of list) groups.set(kindOf(c.subject), [...(groups.get(kindOf(c.subject)) ?? []), c]);
  const passRate = gates.length ? Math.round((gates.filter((g) => g.ok).length / gates.length) * 100) : null;
  const card = (label: string, value: string) => `<div class="card"><div class="v">${esc(value)}</div><div class="l">${esc(label)}</div></div>`;
  const sections = [...groups].map(([k, cs]) => `<h3>${esc(k)}</h3><ul>${cs.map((c) => `<li><code>${esc(c.hash)}</code> ${esc(c.subject)} <span class="muted">${esc(c.date)}</span></li>`).join('')}</ul>`).join('');
  const evidenceRows = [...gates, ...approvals, ...reviews].sort((a, b) => a.seq - b.seq).map((e) => `<tr><td>#${e.seq}</td><td>${esc(e.at.slice(0, 16).replace('T', ' '))}</td><td>${esc(e.kind)}</td><td>${e.ok ? '<span class="ok">pass</span>' : '<span class="bad">fail</span>'}</td><td>${esc((e.gates ?? []).map((g) => `${g.name} ${g.code === 0 ? 'ok' : `exit ${g.code}`}`).join(', ') || e.note || e.by)}</td><td><code>${esc(e.change.slice(0, 12))}</code></td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(o.title)}</title>
<style>
:root{--fg:#1d1d1f;--muted:#6e6e73;--line:#e5e5ea;--ok:#1a7f37;--bad:#cf222e;--bg:#fff;--card:#f5f5f7}
@media (prefers-color-scheme:dark){:root{--fg:#f5f5f7;--muted:#a1a1a6;--line:#38383a;--bg:#111;--card:#1c1c1e;--ok:#3fb950;--bad:#ff7b72}}
body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--fg);background:var(--bg);max-width:52rem;margin:2rem auto;padding:0 16px}
h1{font-size:1.7rem;margin:0}h2{margin-top:2rem;border-bottom:1px solid var(--line);padding-bottom:.3rem}h3{margin-bottom:.3rem}
.muted{color:var(--muted)}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.75rem;margin:1.5rem 0}
.card{background:var(--card);border-radius:10px;padding:.8rem 1rem}.v{font-size:1.5rem;font-weight:650}.l{color:var(--muted);font-size:.85rem}
table{border-collapse:collapse;width:100%;font-size:.9rem}td,th{border-bottom:1px solid var(--line);padding:.35rem .4rem;text-align:left;vertical-align:top}
code{font:.85em ui-monospace,SFMono-Regular,Menlo,monospace}.ok{color:var(--ok);font-weight:600}.bad{color:var(--bad);font-weight:600}
ul{padding-left:1.2rem}@media print{body{margin:0;max-width:none}.card{border:1px solid var(--line)}a{color:inherit}}
</style></head><body>
<h1>${esc(o.title)}</h1>
<p class="muted">${o.client ? `Prepared for ${esc(o.client)} · ` : ''}${esc(basename(root))} · ${esc(o.since)} to ${esc(o.until)}</p>
<div class="cards">${card('commits', String(list.length))}${card('files changed', String(st.files))}${card('lines added / removed', `+${st.added} / -${st.removed}`)}${card('gate runs passed', passRate === null ? 'n/a' : `${passRate}%`)}${card('approvals', String(approvals.length))}${card('work items done', String(done.length))}</div>
<h2>What was delivered</h2>${done.length ? `<ul>${done.map((i) => `<li>${esc(i.title)}${i.evidence ? ` <span class="muted">(checks ${esc(i.evidence.checks)})</span>` : ''}</li>`).join('')}</ul>` : ''}${sections || '<p class="muted">No commits in this period.</p>'}
<h2>How it was proven</h2>
${evidenceRows ? `<table><thead><tr><th>#</th><th>when (UTC)</th><th>kind</th><th>result</th><th>detail</th><th>change</th></tr></thead><tbody>${evidenceRows}</tbody></table>` : '<p class="muted">No recorded evidence in this period.</p>'}
<p class="muted">Evidence ledger: ${ledger.length} entries, hash chain ${chain.ok ? 'intact' : `<span class="bad">broken at line ${chain.line}</span>`}. Each entry fingerprints the exact change it covers, so any later edit needs new evidence.</p>
<p class="muted">Generated ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC${o.credit ? ' with OneCrew OS' : ''}. Contains commit subjects and results only, no source code.</p>
</body></html>`;
}

function chrome(): string | null {
  const env = process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : process.platform === 'win32'
      ? [`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`]
      : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/pw-browsers/chromium', '/snap/bin/chromium'];
  for (const c of candidates) if (c && existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

export function activate(ctx: Ctx): void {
  command(ctx, 'build', 'build a client-ready HTML report from git, the evidence ledger and the work map', (argv) => {
    const p = args(argv, ['credit'], ['since', 'until', 'title', 'client', 'out']);
    const root = repoRoot();
    const until = p.str('until') ?? localDay();
    const since = p.str('since') ?? localDay(new Date(Date.now() - 30 * 86400_000));
    for (const d of [since, until]) if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new UsageError('build [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--title t] [--client name] [--out file.html] [--credit]');
    const title = p.str('title') ?? `${basename(root)}: delivery report`;
    const file = resolve(p.str('out') ?? `delivery-report-${since}-to-${until}.html`);
    writeFileSync(file, build(root, { since, until, title, ...(p.str('client') ? { client: p.str('client')! } : {}), credit: p.has('credit') }));
    out(`Report written: ${file}`);
    return 0;
  });

  command(ctx, 'pdf', 'print an HTML report to PDF with a local Chrome or Chromium', (argv) => {
    const p = args(argv, [], ['out']);
    const [html] = p.pos;
    if (!html || !existsSync(html)) throw new UsageError('pdf <file.html> [--out file.pdf]');
    const bin = chrome();
    if (!bin) throw new Error('no Chrome, Chromium or Edge found; install one or set CHROME_PATH (or print the HTML from any browser)');
    const pdf = resolve(p.str('out') ?? html.replace(/\.html?$/i, '') + '.pdf');
    const r = spawnSync(bin, ['--headless', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${pdf}`, `file://${resolve(html)}`], { encoding: 'utf8', timeout: 120_000 });
    if (!existsSync(pdf)) throw new Error(`the browser did not write the PDF (exit ${r.status}): ${(r.stderr ?? '').trim().slice(-300)}`);
    out(`PDF written: ${pdf}`);
    return 0;
  });

  command(ctx, 'share', 'upload a report to an expiring link on the onecrew platform (anyone with the link can read it)', async (argv) => {
    const p = args(argv, [], ['days']);
    const [html] = p.pos;
    if (!html || !existsSync(html)) throw new UsageError('share <file.html> [--days 1-30]');
    if (!ctx.platform) throw new Error(platformMissing('a share link', 'Send the file itself: onecrew reports pdf <file.html> makes a PDF of it'));
    const days = p.num('days') ?? 7;
    if (!Number.isInteger(days) || days < 1 || days > 30) throw new UsageError('--days 1..30');
    const r = await ctx.platform('POST', 'shares', { html: readFileSync(html, 'utf8'), days, title: basename(html) });
    if (r.status !== 200) throw new Error(`the platform answered ${r.status}: ${JSON.stringify(r.json).slice(0, 200)}`);
    const s = r.json as { id: string; url: string; expiresAt: number };
    out(`Shared until ${new Date(s.expiresAt * 1000).toISOString().slice(0, 10)}: ${s.url}\nRevoke it any time with onecrew reports unshare ${s.id}`);
    return 0;
  });

  command(ctx, 'shares', 'your live share links', async () => {
    if (!ctx.platform) throw new Error(platformMissing('a share link', 'Send the file itself: onecrew reports pdf <file.html> makes a PDF of it'));
    const r = await ctx.platform('GET', 'shares');
    if (r.status !== 200) throw new Error(`the platform answered ${r.status}`);
    const list = (r.json as { shares: { id: string; title: string; url: string; expiresAt: number }[] }).shares;
    out(list.length ? table([['id', 'report', 'expires', 'link'], ...list.map((s) => [s.id, s.title, new Date(s.expiresAt * 1000).toISOString().slice(0, 10), s.url])]) : 'No live share links.');
    return 0;
  });

  command(ctx, 'unshare', 'revoke a share link now', async (argv) => {
    // Read the id as given: a link made before ids stopped starting with '-' would read as an option.
    const id = argv.length === 1 ? argv[0] : args(argv).pos[0];
    if (!id || !/^[A-Za-z0-9_-]{10,64}$/.test(id)) throw new UsageError('unshare <id>');
    if (!ctx.platform) throw new Error(platformMissing('a share link', 'Send the file itself: onecrew reports pdf <file.html> makes a PDF of it'));
    const r = await ctx.platform('DELETE', `shares/${id}`);
    if (r.status !== 200) throw new Error(r.status === 404 ? 'no such share link' : `the platform answered ${r.status}`);
    out(`Revoked ${id}.`);
    return 0;
  });
}
