/**
 * Lead attribution and AI visibility, local and free (issue 163). A small first-party script records where a visitor
 * came from (referrer, UTM tags, landing page) for the length of their visit and adds it to the site's forms as hidden
 * fields, so a submission carries its source to whatever already receives the form. The reports read a submissions
 * export and the web server's access log; nothing is sent to an analytics service.
 */

/** Hosts of AI services: a visit or submission from one of these is in the `ai` bucket. */
export const AI_REFERRERS: Record<string, string> = {
  'chatgpt.com': 'ChatGPT', 'chat.openai.com': 'ChatGPT', 'perplexity.ai': 'Perplexity', 'www.perplexity.ai': 'Perplexity',
  'gemini.google.com': 'Gemini', 'claude.ai': 'Claude', 'copilot.microsoft.com': 'Copilot', 'you.com': 'You.com', 'chat.deepseek.com': 'DeepSeek',
};
/** User agents of AI crawlers and fetchers, matched case-insensitively within the agent string. */
export const AI_AGENTS: Record<string, string> = {
  GPTBot: 'OpenAI (training)', 'OAI-SearchBot': 'OpenAI (search)', 'ChatGPT-User': 'ChatGPT (on request)',
  ClaudeBot: 'Anthropic (training)', 'Claude-SearchBot': 'Anthropic (search)', 'Claude-User': 'Claude (on request)',
  PerplexityBot: 'Perplexity (search)', 'Perplexity-User': 'Perplexity (on request)', CCBot: 'Common Crawl', Bytespider: 'ByteDance',
};
const SEARCH = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.[a-z]+|baidu\.com|ecosia\.org|search\.brave\.com)$/;
const SOCIAL = /(^|\.)(linkedin\.com|lnkd\.in|x\.com|twitter\.com|t\.co|facebook\.com|instagram\.com|reddit\.com|news\.ycombinator\.com|youtube\.com|threads\.net|mastodon\.social)$/;

export type Bucket = 'ai' | 'search' | 'social' | 'campaign' | 'referral' | 'direct';

const host = (u: string | undefined): string => { if (!u) return ''; try { return new URL(u.includes('://') ? u : `https://${u}`).hostname.toLowerCase(); } catch { return ''; } };
const aiName = (h: string): string | undefined => AI_REFERRERS[h] ?? Object.entries(AI_REFERRERS).find(([k]) => h.endsWith(`.${k}`))?.[1];

/** Which bucket a visit or submission belongs to, and the source's name. UTM tags win over the referrer when both say something. */
export function bucketOf(x: { referrer?: string; utm_source?: string; utm_medium?: string; site?: string }): { bucket: Bucket; source: string } {
  const src = (x.utm_source ?? '').trim().toLowerCase();
  const ref = host(x.referrer);
  const ai = aiName(src.replace(/^https?:\/\//, '').replace(/\/.*$/, '')) ?? aiName(ref);
  if (ai) return { bucket: 'ai', source: ai };
  if (src) return { bucket: /^(cpc|paid|ppc)$/i.test(x.utm_medium ?? '') ? 'campaign' : SEARCH.test(src) ? 'search' : SOCIAL.test(src) ? 'social' : 'campaign', source: src };
  if (!ref || (x.site && ref === host(x.site))) return { bucket: 'direct', source: 'direct' };
  if (SEARCH.test(ref)) return { bucket: 'search', source: ref };
  if (SOCIAL.test(ref)) return { bucket: 'social', source: ref };
  return { bucket: 'referral', source: ref };
}

/** Reads a submissions export: JSON lines, a JSON array, or CSV with a header row. Field names are the script's own. */
export function readSubmissions(text: string): Record<string, string>[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith('[')) return (JSON.parse(t) as Record<string, string>[]);
  if (t.startsWith('{')) return t.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, string>);
  const rows = t.split(/\r?\n/).map(splitCsv);
  const head = rows.shift() ?? [];
  return rows.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}
function splitCsv(line: string): string[] {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

const field = (r: Record<string, string>, k: string): string | undefined => r[`onecrew_${k}`] ?? r[k];

export interface LeadReport { total: number; buckets: Record<Bucket, number>; sources: { bucket: Bucket; source: string; count: number }[]; landing: { page: string; count: number }[] }

export function leadReport(rows: Record<string, string>[], site?: string): LeadReport {
  const buckets: Record<Bucket, number> = { ai: 0, search: 0, social: 0, campaign: 0, referral: 0, direct: 0 };
  const sources = new Map<string, { bucket: Bucket; source: string; count: number }>();
  const landing = new Map<string, number>();
  for (const r of rows) {
    const b = bucketOf({ referrer: field(r, 'referrer'), utm_source: field(r, 'utm_source'), utm_medium: field(r, 'utm_medium'), ...(site ? { site } : {}) });
    buckets[b.bucket]++;
    const k = `${b.bucket}\u0000${b.source}`;
    sources.set(k, { ...b, count: (sources.get(k)?.count ?? 0) + 1 });
    const page = field(r, 'landing');
    if (page) { let p = page; try { p = new URL(page).pathname; } catch { /* already a path */ } landing.set(p, (landing.get(p) ?? 0) + 1); }
  }
  return { total: rows.length, buckets, sources: [...sources.values()].sort((a, b) => b.count - a.count), landing: [...landing].map(([page, count]) => ({ page, count })).sort((a, b) => b.count - a.count) };
}

export interface AiVisit { day: string; service: string; kind: 'crawler' | 'referral'; path: string; count: number }

const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

/** AI readers in a web server access log (combined log format): crawlers by user agent, visitors by AI referrer, per day and page. */
export function aiVisits(log: string): AiVisit[] {
  const out = new Map<string, AiVisit>();
  const agents = Object.entries(AI_AGENTS).map(([k, v]) => [k.toLowerCase(), v] as const);
  for (const line of log.split(/\r?\n/)) {
    const m = line.match(/\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):[^\]]*\]\s+"[A-Z]+\s+(\S+)[^"]*"\s+(\d{3})\s+\S+\s+"([^"]*)"\s+"([^"]*)"/);
    if (!m) continue;
    const [, dd, mon, yyyy, target, status, ref, ua] = m as unknown as string[];
    if (!status!.startsWith('2') && !status!.startsWith('3')) continue;
    const day = `${yyyy}-${MONTHS[mon!] ?? '00'}-${dd}`;
    const path = target!.split('?')[0]!;
    const lowUa = ua!.toLowerCase();
    const crawler = agents.find(([k]) => lowUa.includes(k))?.[1];
    const referral = crawler ? undefined : aiName(host(ref === '-' ? '' : ref));
    const service = crawler ?? referral;
    if (!service) continue;
    const kind = crawler ? 'crawler' as const : 'referral' as const;
    const key = `${day}\u0000${service}\u0000${kind}\u0000${path}`;
    out.set(key, { day, service, kind, path, count: (out.get(key)?.count ?? 0) + 1 });
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day) || b.count - a.count || a.service.localeCompare(b.service));
}

/** Saved AI reads, one entry per day, so the report can show change over time. Written by `onecrew site ai-visits --save`. */
export interface AiHistory { version: 1; days: Record<string, AiVisit[]> }

export const AI_HISTORY_FILE = '.onecrew/site/ai-visits.json';

export function readAiHistory(text: string | undefined): AiHistory {
  if (!text) return { version: 1, days: {} };
  const raw = JSON.parse(text) as Partial<AiHistory>;
  if (raw.version !== 1 || !raw.days || typeof raw.days !== 'object') throw new Error(`${AI_HISTORY_FILE} is not an AI visits history`);
  return { version: 1, days: raw.days };
}

const total = (rows: AiVisit[]): number => rows.reduce((n, r) => n + r.count, 0);

/**
 * Adds a run's rows to the history, a whole day at a time. A log only grows, so a day's count can only rise between
 * runs over the same log; a run that saw fewer reads of a day than are saved saw less of that day (the older part was
 * rotated into a file it was not given) and leaves that day as it was.
 */
export function mergeAiHistory(history: AiHistory, rows: AiVisit[]): { history: AiHistory; added: string[]; updated: string[]; kept: string[] } {
  const byDay = new Map<string, AiVisit[]>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const days = { ...history.days };
  const added: string[] = []; const updated: string[] = []; const kept: string[] = [];
  for (const [day, dayRows] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) {
    const saved = days[day];
    if (!saved) { days[day] = dayRows; added.push(day); continue; }
    if (total(dayRows) >= total(saved)) { days[day] = dayRows; updated.push(day); } else kept.push(day);
  }
  return { history: { version: 1, days }, added, updated, kept };
}

export interface AiTrend { from: string; to: string; services: { service: string; kind: AiVisit['kind']; recent: number; before: number }[]; pages: { path: string; count: number }[] }

const dayShift = (day: string, by: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

/** The last `span` days of the history, ending on its newest day, against the `span` days before them. */
export function aiTrend(history: AiHistory, span = 7): AiTrend | undefined {
  const days = Object.keys(history.days).sort();
  const to = days.at(-1);
  if (!to) return undefined;
  const from = dayShift(to, -(span - 1)); const beforeFrom = dayShift(from, -span);
  const services = new Map<string, { service: string; kind: AiVisit['kind']; recent: number; before: number }>();
  const pages = new Map<string, number>();
  for (const day of days) {
    if (day < beforeFrom) continue;
    const recent = day >= from;
    for (const r of history.days[day]!) {
      const key = `${r.service}\u0000${r.kind}`;
      const s = services.get(key) ?? { service: r.service, kind: r.kind, recent: 0, before: 0 };
      if (recent) { s.recent += r.count; pages.set(r.path, (pages.get(r.path) ?? 0) + r.count); } else s.before += r.count;
      services.set(key, s);
    }
  }
  return {
    from, to,
    services: [...services.values()].sort((a, b) => b.recent - a.recent || b.before - a.before || a.service.localeCompare(b.service)),
    pages: [...pages].map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)),
  };
}

/**
 * The form script the scaffold writes. It keeps the first source of a visit in sessionStorage (gone when the tab
 * closes), adds hidden onecrew_* fields to each form when it is submitted, honours Do Not Track and Global Privacy
 * Control, and makes no network request of its own.
 */
export const ATTRIBUTION_SCRIPT = `// OneCrew OS form attribution: first-party, no network requests, no cookies. Include it on pages with forms:
// <script src="/onecrew-attribution.js" defer></script>
(function () {
  try {
    if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;
    var key = 'onecrew-source';
    var saved = sessionStorage.getItem(key);
    if (!saved) {
      var q = new URLSearchParams(location.search);
      var s = { referrer: document.referrer || '', landing: location.pathname };
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) { if (q.get(k)) s[k] = q.get(k).slice(0, 200); });
      sessionStorage.setItem(key, JSON.stringify(s));
      saved = JSON.stringify(s);
    }
    var data = JSON.parse(saved);
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      Object.keys(data).forEach(function (k) {
        var name = 'onecrew_' + k;
        if (form.querySelector('input[name="' + name + '"]')) return;
        var input = document.createElement('input');
        input.type = 'hidden'; input.name = name; input.value = String(data[k]).slice(0, 500);
        form.appendChild(input);
      });
    }, true);
  } catch (err) { /* storage blocked: the form still submits as before */ }
})();
`;
