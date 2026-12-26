/**
 * The look of every page the servers draw themselves, before or without the web app: signing in to a company server,
 * the account site, the phone Inbox. The colors, the mark and the shapes are the ones of the product website, so a
 * person who comes from there sees the same product. No page needs a script, a font or a picture from another place.
 */
import { MAKER } from './npm-package.ts';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const SITE = 'https://onecrewos.com';

/** The product mark, inline so a strict content policy needs no image source. */
export const MARK = '<svg viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="22" fill="#0e7490"/><path d="M17 34 L33 50 L17 66 M46 28 H72 M46 50 H64 M46 72 H72" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="84" cy="28" r="5.5" fill="#5eead4"/><circle cx="76" cy="50" r="5.5" fill="#fbbf24"/><circle cx="84" cy="72" r="5.5" fill="#5eead4"/></svg>';
export const GITHUB_MARK = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';
/** The mark as a tab icon that needs no address of its own; the page's policy must allow `img-src data:`. */
const DATA_ICON = `data:image/svg+xml,${encodeURIComponent(MARK.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))}`;

export const CSS = `:root{color-scheme:light dark;--fg:#0f172a;--muted:#475569;--line:#d9e1ec;--bg:#f5f7fa;--card:#ffffff;--soft:#eaeff5;--accent:#0e7490;--accent-strong:#155e75;--accent-fg:#fff;--ok:#14532d;--ok-bg:#dcfce7;--bad:#912018;--bad-bg:#fef3f2;--focus:#0b5fff}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf7;--muted:#9fb0c8;--line:#243350;--bg:#0b1220;--card:#111a2e;--soft:#17233b;--accent:#22d3ee;--accent-strong:#67e8f9;--accent-fg:#052a33;--ok:#86efac;--ok-bg:#0f2e1d;--bad:#fecdca;--bad-bg:#3b1512;--focus:#7aa7ff}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;min-height:100vh;display:flex;flex-direction:column;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:var(--bg);-webkit-font-smoothing:antialiased}
header{background:var(--card);border-bottom:1px solid var(--line)}header .in{max-width:64rem;margin:0 auto;padding:0 20px;min-height:64px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 16px}
.brand{display:flex;align-items:center;gap:10px;color:var(--fg);text-decoration:none;font-weight:700}.brand svg{width:28px;height:28px}
nav a,nav strong{display:inline-block;padding:8px 12px;border-radius:8px;font-weight:500}nav a{color:var(--muted);text-decoration:none}nav a:hover{background:var(--soft);color:var(--fg)}nav strong{background:var(--soft)}
main{width:100%;max-width:30rem;margin:48px auto;padding:32px;background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:0 1px 2px rgba(15,23,42,.06),0 12px 32px rgba(15,23,42,.08)}
body.wide main{max-width:64rem;background:transparent;border:0;box-shadow:none;padding:0 20px}
h1{font-size:1.7rem;line-height:1.2;letter-spacing:-.02em;margin:0 0 16px}h2{font-size:1.1rem;margin:28px 0 8px}h3{font-size:1rem;margin:22px 0 6px}a{color:var(--accent);text-underline-offset:3px}a:hover{color:var(--accent-strong)}
p{margin:0 0 14px}:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:6px}
form{display:grid;gap:14px;margin:8px 0 0}form.inline{display:inline}label{display:grid;gap:6px;font-weight:600;font-size:.95rem}
input{font:inherit;width:100%;min-height:46px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--fg)}input[type=radio],input[type=checkbox]{width:auto;min-height:0;margin:.35em 0 0}textarea,select{font:inherit;width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--fg)}select{min-height:46px}fieldset{border:0;padding:0;margin:0;display:grid;gap:8px}legend{font-weight:600;padding:0;margin-bottom:6px}.check{display:flex;gap:10px;align-items:flex-start;font-weight:400}.away{position:absolute;left:-9999px}
input:focus{border-color:var(--accent);outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 25%,transparent)}
button,.button{font:inherit;font-weight:600;min-height:46px;background:var(--accent);color:var(--accent-fg);border:1px solid var(--accent);border-radius:10px;padding:10px 18px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:10px}button svg,.button svg{width:20px;height:20px;flex:none}
button:hover,.button:hover{background:var(--accent-strong);border-color:var(--accent-strong);color:var(--accent-fg)}
button.secondary,.button.secondary{background:transparent;color:var(--fg);border:1px solid var(--line)}button.secondary:hover,.button.secondary:hover{background:var(--soft);color:var(--fg)}
button.link{min-height:0;padding:0;border:0;background:none;color:var(--accent);font-weight:500;text-decoration:underline;text-underline-offset:3px;justify-self:start}button.link:hover{background:none;color:var(--accent-strong)}
button.danger{background:#b42318;border-color:#b42318;color:#fff}button.danger:hover{background:#912018;border-color:#912018;color:#fff}
.muted{color:var(--muted);font-size:.93rem}.note{background:var(--soft);border-left:4px solid var(--accent);border-radius:8px;padding:12px 16px}.bad{background:var(--bad-bg);color:var(--bad);border-radius:8px;padding:12px 16px}
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));gap:20px}.plan{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px;display:flex;flex-direction:column}.plan h2{margin-top:0}
.price{font-size:2rem;font-weight:800;letter-spacing:-.02em}.plan ul{padding-left:1.1rem}.plan form,.plan>a:last-child{margin-top:auto}
.tag{display:inline-block;font-size:.75rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;border-radius:999px;padding:2px 9px;background:var(--soft);color:var(--muted)}
ul.devices{list-style:none;padding:0;margin:0 0 14px}ul.devices li{display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--line);padding:10px 0}
code{font:.9em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--soft);padding:.12em .4em;border-radius:6px;overflow-wrap:anywhere}
.code{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px;padding:12px 12px 12px 18px;border:1px solid var(--line);border-radius:12px;background:var(--bg)}.code code{font-size:1.6rem;font-weight:700;letter-spacing:.08em;background:none;padding:0}.code button{min-height:40px;padding:6px 14px}
ol.steps{list-style:none;counter-reset:s;margin:0 0 18px;padding:0;display:grid;gap:14px}ol.steps li{counter-increment:s;display:grid;grid-template-columns:28px 1fr;gap:12px}ol.steps li::before{content:counter(s);width:28px;height:28px;border-radius:50%;background:var(--soft);color:var(--accent);font-weight:700;font-size:.9rem;display:grid;place-items:center}
.split{flex:1;display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr)}.split aside{background:linear-gradient(150deg,#0b576c,#0e7490 60%,#0b1220 160%);color:#fff;padding:48px clamp(24px,6vw,80px);display:flex;flex-direction:column;justify-content:space-between;gap:40px}
.split aside .brand{color:#fff;font-size:1.1rem}.split aside .brand svg{width:36px;height:36px}.split aside h2{font-size:clamp(1.6rem,2.6vw,2.3rem);line-height:1.2;letter-spacing:-.02em;margin:0 0 14px;max-width:26rem}.split aside p{color:#d5eef4;max-width:28rem}
.split aside ul{list-style:none;margin:24px 0 0;padding:0;display:grid;gap:12px;color:#e8f7fa}.split aside li{display:flex;gap:12px}.split aside li::before{content:"";flex:none;width:9px;height:9px;margin-top:.5em;border-radius:50%;background:#5eead4}.split aside small{color:#d5eef4}
.split .side{display:grid;place-items:center;padding:32px 20px}.split main{margin:0;max-width:27rem}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;background:var(--card);border:1px solid var(--line);border-radius:12px}td,th{border-bottom:1px solid var(--line);padding:.6rem .8rem;text-align:left;vertical-align:top}th{color:var(--muted);font-size:.85rem}td form{display:inline-flex;flex-wrap:wrap;gap:8px;margin:4px 0}td input{width:auto}td button,.app p button{min-height:40px;padding:6px 14px}.app p form{display:inline-flex}
footer{max-width:64rem;margin:auto auto 0;padding:24px 20px;color:var(--muted);font-size:.85rem;text-align:center}footer a{color:inherit}
@media (max-width:820px){.split{display:block}.split aside{padding:20px 24px;gap:0}.split aside div,.split aside small{display:none}.split .side{padding:28px 14px}}
@media (max-width:40rem){main{width:auto;margin:20px 12px;padding:22px}body.wide main{margin:20px 0;padding:0 14px}table,tbody,tr,td{display:block}table{border:0;background:none}th{display:none}tr{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.7rem .9rem;margin-bottom:10px}td{border:0;padding:.15rem 0}td input{width:100%}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;

export interface BrandPage {
  title: string;
  /** The page's own content; every value in it is escaped by whoever wrote it. */
  body: string;
  /** `split` puts the product beside a sign-in, `wide` is for lists, `narrow` is one card. */
  layout?: 'narrow' | 'wide' | 'split';
  /** The header's own links, and where its mark leads. */
  nav?: string;
  home?: string;
  /** More for the head: icons, a manifest, a refresh. */
  head?: string;
  /** A tab icon with an address; without one the mark itself is used. */
  icon?: string;
}

const LINKS = `<a href="${SITE}/learn.html" target="_blank" rel="noopener noreferrer">Help</a> · <a href="${SITE}/privacy.html" target="_blank" rel="noopener noreferrer">Privacy</a>`;
const FOOT = `© ${new Date().getFullYear()} ${esc(MAKER)} All rights reserved.`;
const ASIDE = `<aside><a class="brand" href="${SITE}" target="_blank" rel="noopener noreferrer">${MARK}<span>OneCrew OS</span></a><div><h2>Keep every coding agent and repository on track</h2><p>Nothing is lost between sessions, and nothing is called done without proof.</p><ul><li>One place for your people, projects and assistants</li><li>Each person sees only what their role allows</li><li>Every decision is recorded with who made it</li></ul></div><small>${FOOT}</small></aside>`;

export function brandPage(p: BrandPage): string {
  const layout = p.layout ?? 'narrow';
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(p.title)} · OneCrew OS</title><link rel="icon" href="${esc(p.icon ?? DATA_ICON)}">${p.head ?? ''}<style>${CSS}</style></head><body class="${layout === 'split' ? 'signing-in' : layout}">`;
  if (layout === 'split') return `${head}<div class="split">${ASIDE}<div class="side"><main>${p.body}<p class="muted" style="margin:22px 0 0">${LINKS}</p></main></div></div></body></html>`;
  return `${head}<header><div class="in"><a class="brand" href="${esc(p.home ?? '/')}">${MARK}<span>OneCrew OS</span></a>${p.nav ? `<nav>${p.nav}</nav>` : ''}</div></header><main${layout === 'wide' ? ' class="app"' : ''}>${p.body}</main><footer>${FOOT} ${LINKS}</footer></body></html>`;
}
