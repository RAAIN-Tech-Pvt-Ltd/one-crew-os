/**
 * The web pages beside the terminal page (ADR 0009): Inbox, Projects, Git, Work map, Agents, Quality, Releases,
 * Settings, Briefings, Roles, Connections, Runs, People and Decisions. Each page reads
 * and writes through the role service the `role` and `inbox` commands call; this file only wires names to it and
 * renders. Pages are laid out for screens from 360 pixels wide, and every text a role read is shown as text, never as
 * markup.
 */
import { AgentOpsStore } from '../core/agentops/store.ts';
import { dataHome } from '../core/paths.ts';
import { join } from 'node:path';
import { signInRequired } from '../core/company/signin-rule.ts';
import type { GitHubApi } from '../core/roles/github.ts';
import { makeReady, type Answers } from '../core/roles/ready.ts';
import { answerItem, roleSpend, briefings, connectionRows, customizeRole, inboxEntries, roleRows, roleRuns, setConnection, setRepositories, switchRole, packsAt, type InboxAnswer, type Where } from '../core/roles/service.ts';
import { readSettings, ROLE_NAME } from '../core/roles/pack.ts';
import { runNow } from '../core/host/assistants.ts';
import { inventory } from '../core/company/repos.ts';
import type { WebAction } from './server.ts';
import { hasScopes, tree, scopeChoices, scopeView, setCurrentScope } from '../core/company/scopes.ts';
import { type Wide, wideFor, wideItems, wideSpend } from '../core/hub/wide.ts';
import type { Http } from '../core/hub/signin.ts';

export const PAGES = [
  { path: '/inbox', title: 'Inbox', lead: 'What the role assistants found that needs you: most severe first.' },
  { path: '/projects', title: 'Projects', lead: 'Each project on this computer: start, stop, restart and read what it printed.' },
  { path: '/git', title: 'Git', lead: 'The branch, what changed, commit, pull and push with the same checks as the terminal, and your pull requests and issues on GitHub.' },
  { path: '/work', title: 'Work map', lead: 'The open work in order: claim an item, note progress and mark it done.' },
  { path: '/agents', title: 'Agents', lead: 'Each agent session, what it is doing and the requests waiting for your yes or no.' },
  { path: '/quality', title: 'Quality', lead: 'Whether the checks passed on these files, the standards kit and the repository audit.' },
  { path: '/releases', title: 'Releases', lead: 'The next version and why, each open release and its next step.' },
  { path: '/settings', title: 'Settings', lead: 'The same settings config changes in the terminal.' },
  { path: '/briefings', title: 'Reports', lead: 'What the assistants and your jobs reported, newest first.' },
  { path: '/roles', title: 'Role assistants', lead: 'Each role assistant, when it runs and whether it is on.' },
  { path: '/connections', title: 'Connections', lead: 'What the roles may read and write here.' },
  { path: '/runs', title: 'Runs', lead: 'Every role run: when, why it started and how it ended.' },
  { path: '/people', title: 'People', lead: 'Everyone in the employee registry: their teams, what they may reach and whether onboarding is done.' },
  { path: '/decisions', title: 'Decisions', lead: 'The company\'s decisions, newest first: approve or reject what waits for someone with the authority.' },
] as const;

export const isPage = (path: string): boolean => PAGES.some((p) => p.path === path);

/** A command's lines as an action's answer: the first is the headline, the rest is shown under it. */
export const told = (t: string): { said: string; lines?: string[] } => { const [said, ...lines] = t.split('\n'); return { said: said!, ...(lines.length ? { lines } : {}) }; };

const list = (v: unknown, by: RegExp): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(by));
/** What the Set up form of an assistant sends. */
export const answersOf = (b: Record<string, unknown>): Answers => ({
  repositories: list(b.repositories, /[\s,]+/), objectives: list(b.objectives, /\r?\n/),
  ...(typeof b.spending === 'string' ? { spending: b.spending } : {}), ...(b.monthBudget !== undefined ? { monthBudget: Number(b.monthBudget) } : {}),
});

/** The data endpoints and actions the pages use, each one call into the role service. */
export function rolePagesApi(w: Where, api?: GitHubApi, http?: Http): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v) throw new Error(`${what} is required`); return v; };
  // Who answers, for a role that has owners: an employee id, and a stated profile that a registry overrides. Where the
  // company requires the sign-in, the answer is always this computer's GitHub sign-in, whatever was typed (#215).
  const as = (body: Record<string, unknown>): { as?: { id: string; authority?: string } } => signInRequired(w.root) ? { as: { id: 'me' } } : typeof body.by === 'string' && body.by ? { as: { id: body.by, ...(typeof body.authority === 'string' && body.authority ? { authority: body.authority } : {}) } } : {};
  const answer = (body: Record<string, unknown>, a: InboxAnswer): Promise<unknown> => answerItem(w, text(body.id, 'id'), a, { ...as(body), ...(typeof body.reason === 'string' ? { reason: body.reason } : {}), ...(a === 'approve' && (typeof body.issueType === 'string' || typeof body.issueTitle === 'string') ? { issue: { ...(typeof body.issueType === 'string' && body.issueType ? { type: body.issueType } : {}), ...(typeof body.issueTitle === 'string' ? { title: body.issueTitle } : {}) } } : {}), ...(api ? { api } : {}) });
  // A wider scope adds the other workspaces' records from the hub (#254), read only; the hub's address and sign-in are
  // this person's, kept by onecrew scope hub and onecrew hub signin.
  const inScope = async <T extends object>(none: T, read: () => T, more: (wide: Wide) => object): Promise<T & { note?: string; hub?: object }> => {
    const wide = await wideFor(w.root, w.home, http);
    if (!wide) return read();
    return { ...(wide.here ? read() : none), note: wide.note, ...(wide.from ? { hub: { from: wide.from, ...more(wide) } } : {}) };
  };
  return {
    endpoints: {
      // Records belong to this workspace, so a scope that leaves it out shows none of them, with the reason.
      inbox: (q) => {
        const role = q.get('role') || undefined;
        if (role !== undefined && !ROLE_NAME.test(role)) throw new Error('role is a role name, such as team-lead');
        // Notes sent to one role are this workspace's own: the hub's summaries do not say who a note went to.
        return inScope({ items: [] }, () => ({ items: inboxEntries(w, q.get('all') === '1', role) }), (wide) => ({ items: role === undefined ? wideItems(wide, q.get('all') === '1') : [] }));
      },
      briefings: () => inScope({ briefings: [] }, () => ({ briefings: briefings(w) }), (wide) => ({ briefings: wide.workspaces.flatMap((x) => x.briefings.map((b) => ({ ...b, workspace: x.workspace }))).sort((a, b) => b.at - a.at) })),
      roles: () => roleRows(w),
      connections: () => ({
        connections: connectionRows(w), repositories: readSettings(w.root).repositories ?? [],
        known: [...new Set([...tree(w.root).projects.flatMap((p) => p.repos ?? []), ...inventory(w.root).filter((r) => !r.archived).map((r) => r.fullName)])].sort(),
      }),
      roleruns: () => inScope({ runs: [], spend: [] }, () => ({ runs: roleRuns(w, 1000), spend: roleSpend(w) }), (wide) => ({ runs: wide.workspaces.flatMap((x) => x.runs.map((r) => ({ ...r, workspace: x.workspace }))).sort((a, b) => b.at - a.at).slice(0, 100), spend: wideSpend(wide) })),
      scope: () => ({ ...scopeView(w.root, w.home), choices: hasScopes(w.root) ? scopeChoices(w.root) : [] }),
    },
    actions: {
      // Approving writes outside this computer (an issue), so the browser must say it means it.
      'inbox-approve': { confirm: true, run: (b) => answer(b, 'approve') },
      'inbox-reject': { run: (b) => answer(b, 'reject') },
      'inbox-return': { run: (b) => answer(b, 'return') },
      'inbox-done': { run: (b) => answer(b, 'done') },
      'inbox-ignore': { run: (b) => answer(b, 'ignore') },
      role: { run: (b) => ({ said: switchRole(w, text(b.name, 'name'), b.on === true) }) },
      connection: { run: (b) => ({ said: setConnection(w.root, text(b.name, 'name'), b.on === true) }) },
      'role-run': { run: async (b) => told(await runNow(w, text(b.name, 'name'))) },
      'role-setup': { run: (b) => {
        const name = text(b.name, 'name'), pack = packsAt(w).packs.find((p) => p.name === name);
        if (!pack) throw new Error(`no role '${name}'`);
        return { said: [...makeReady(w.root, pack, answersOf(b)), switchRole(w, name, true)].join(' ') };
      } },
      'role-custom': { run: (b) => {
        const t = (k: string): string | undefined => (typeof b[k] === 'string' ? b[k] as string : undefined);
        return { said: customizeRole(w, text(b.name, 'name'), { instructions: t('instructions'), account: t('account'), model: t('model'), effort: t('effort') }, new AgentOpsStore(join(w.home ?? dataHome(), 'agentops')).accounts()) };
      } },
      'role-repositories': { run: (b) => ({ said: setRepositories(w.root, Array.isArray(b.repositories) ? b.repositories.map(String) : String(b.repositories ?? '').split(/[\s,]+/)) }) },
      scope: { run: (b) => ({ said: `Scope: ${setCurrentScope(w.root, text(b.scope, 'scope'), w.home)}` }) },
    },
  };
}

const esc = (v: string): string => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Where the switch beside the pages goes: the terminal when the server runs one, otherwise the status view. */
export interface Shell { terminal: boolean }

/**
 * The app's navigation: every page, then the switch to the terminal, set apart so it reads as leaving the app. The
 * terminal page and the status view show the way back with `appLink`.
 */
export function navHtml(current: string, o: Shell = { terminal: true }): string {
  const items = PAGES.map((p) => `<li><a href="${p.path}"${p.path === current ? ' aria-current="page"' : ''}>${esc(p.title)}</a></li>`).join('');
  const other = o.terminal ? 'Terminal' : 'Status';
  return `<nav aria-label="Pages" id="side"><p class="brand">OneCrew OS</p><ul>${items}</ul><p class="scope" id="scope"></p><p class="switch"><a href="/" aria-label="Switch to the ${other.toLowerCase()}">${other}</a></p></nav>`;
}

/** The way back to the app from the terminal page and the status view. */
export const APP_LANDING = PAGES[0].path;

/** The page's frame: the same for every page, so moving between them changes only the main area. */
export function pageHtml(path: string, o: Shell = { terminal: true }): string {
  const page = PAGES.find((p) => p.path === path)!;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)} · OneCrew OS</title>
<link rel="stylesheet" href="/pages.css">
<script src="/pages.js" defer></script>
</head>
<body data-page="${esc(page.path.slice(1))}">
<a class="skip" href="#main">Skip to the page</a>
<div class="shell">
${navHtml(path, o)}
<main id="main" tabindex="-1">
<h1>${esc(page.title)}</h1>
<p class="lead">${esc(page.lead)}</p>
<p class="muted keys">Keys: j and k move between cards, g goes to the first.</p>
<p id="said" role="status" aria-live="polite"></p>
<div id="view" aria-busy="true">Loading.</div>
</main>
</div>
</body></html>`;
}

const CSS = `
:root { color-scheme: light dark; --bg: #fafafa; --fg: #1a1a1a; --muted: #555; --line: #d9d9d9; --card: #fff; --accent: #0b57d0; --bad: #a50e0e; --warn: #8a4b00; --good: #0a6b2c; }
@media (prefers-color-scheme: dark) { :root { --bg: #121212; --fg: #ececec; --muted: #b0b0b0; --line: #3a3a3a; --card: #1d1d1d; --accent: #8ab4f8; --bad: #f28b82; --warn: #fdd663; --good: #81c995; } }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
.skip { position: absolute; left: 8px; top: -60px; z-index: 10; padding: 10px 14px; background: var(--accent); color: var(--bg); border-radius: 6px; }
.skip:focus { top: 8px; }
/* Narrow screens: the navigation is a bar across the top whose links wrap; wide screens: a column down the left. */
#side { background: var(--card); border-bottom: 1px solid var(--line); padding: 8px 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
#side .brand { margin: 0; font-weight: 700; flex: 1 0 100%; }
#side ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px; }
#side a { display: flex; align-items: center; padding: 10px 12px; border-radius: 6px; color: var(--fg); text-decoration: none; min-height: 44px; }
#side a[aria-current="page"] { background: var(--accent); color: var(--bg); font-weight: 600; }
#side .switch { margin: 0; }
#side .scope { margin: 0; color: var(--muted, inherit); }
#side .switch a { border: 1px solid var(--line); }
#side a:focus-visible, .skip:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible, article.card:focus { outline: 3px solid var(--accent); outline-offset: 2px; }
main { max-width: 960px; padding: 12px; }
main:focus { outline: none; }
@media (min-width: 48em) {
  .shell { display: grid; grid-template-columns: 13rem 1fr; min-height: 100vh; }
  #side { flex-direction: column; flex-wrap: nowrap; align-items: stretch; border-bottom: 0; border-right: 1px solid var(--line); position: sticky; top: 0; height: 100vh; padding: 16px 12px; }
  #side .brand { flex: none; padding: 0 12px 8px; }
  #side ul { flex-direction: column; }
  #side .switch { margin-top: auto; }
  main { padding: 16px 24px; }
}
h1 { font-size: 1.5rem; margin: 8px 0 0; }
.lead, .muted { color: var(--muted); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin: 12px 0; overflow-wrap: anywhere; }
.card h2 { font-size: 1.05rem; margin: 0 0 4px; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; font-size: .875rem; color: var(--muted); }
.critical, .high, .failed, .refused, .needs { color: var(--bad); font-weight: 600; }
.medium { color: var(--warn); font-weight: 600; }
.on, .ok, .done { color: var(--good); font-weight: 600; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
button { font: inherit; min-height: 44px; padding: 8px 14px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); color: var(--bg); border-color: var(--accent); }
label { display: flex; flex-direction: column; gap: 4px; flex: 1 1 200px; font-size: .875rem; }
input, textarea { font: inherit; min-height: 44px; padding: 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); width: 100%; }
select { font: inherit; min-height: 44px; max-width: 100%; padding: 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); }
label.check { flex-direction: row; align-items: center; gap: 8px; font-size: 1rem; }
label.check input { width: 24px; min-height: 24px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: .875rem/1.4 ui-monospace, Menlo, Consolas, monospace; background: var(--bg); padding: 8px; border-radius: 6px; }
`;

/**
 * The pages' script. It builds every element with textContent, so what a role read (a finding, an issue title, a
 * quote) can never become markup. Writes carry the session's CSRF token and a fresh idempotency key.
 */
const JS = `
'use strict';
const page = document.body.dataset.page;
const view = document.getElementById('view');
const said = document.getElementById('said');
const el = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  for (const k of kids) if (k) n.append(k);
  return n;
};
const when = (t) => new Date(t).toLocaleString();
const get = async (name) => { const r = await fetch('/api/' + name); if (!r.ok) throw new Error(await r.text()); return r.json(); };
let csrf = '';
const act = async (name, body) => {
  if (!csrf) csrf = (await get('session')).csrf;
  const r = await fetch('/api/action/' + name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': csrf, 'idempotency-key': name + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) }, body: JSON.stringify(body) });
  const reply = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(reply.error || r.statusText);
  return reply.result;
};
const run = (fn) => async () => {
  const at = [...view.querySelectorAll('article.card')].findIndex((c) => c.contains(document.activeElement));
  said.textContent = 'Working.';
  try { const r = await fn(); said.textContent = (r && (r.said || r.result)) || 'Done.'; } catch (e) { said.textContent = 'Not done: ' + e.message; }
  await show();
  // The page is drawn again, which drops keyboard focus to the top. Put it back where the person was: the card at the
  // same place (the next one when the answered card has gone), or the page when no card is left (issue 246).
  if (at < 0) return;
  const cards = [...view.querySelectorAll('article.card')];
  const to = cards[Math.min(at, cards.length - 1)] || document.getElementById('main');
  to.setAttribute('tabindex', '-1');
  to.focus();
};
const empty = (text) => el('p', { class: 'muted', text });
// Cards from the other workspaces in a wider scope, read from the hub, under one heading.
const fromHub = (hub, cards) => cards.length ? [el('h2', { text: 'Other workspaces in this scope, from ' + hub.from }), ...cards] : [];
// One file of a run's change set, its diff read only when opened.
const fileDiff = (id, path) => {
  const out = el('pre', { text: '' });
  return el('details', { ontoggle: async (ev) => {
    if (!ev.target.open || out.textContent) return;
    out.textContent = 'Loading.';
    try { const { diff } = await get('runs?id=' + encodeURIComponent(id) + '&file=' + encodeURIComponent(path)); out.textContent = diff || 'No diff was kept for this file.'; } catch (err) { out.textContent = 'Not read: ' + err.message; }
  } }, el('summary', { text: 'Diff of ' + path }), out);
};
// One uncommitted file of a session's folder, diffed against the last commit when opened.
const uncommittedDiff = (id, line, path) => {
  const out = el('pre', { text: '' });
  return el('details', { ontoggle: async (ev) => {
    if (!ev.target.open || out.textContent) return;
    out.textContent = 'Loading.';
    try { const { diff, truncated } = await get('sessions?id=' + encodeURIComponent(id) + '&file=' + encodeURIComponent(path)); out.textContent = (diff || 'git shows no difference for this file.') + (truncated ? '\\n(cut short: run git diff in the terminal for the rest)' : ''); } catch (err) { out.textContent = 'Not read: ' + err.message; }
  } }, el('summary', { text: line }), out);
};

// GitHub on the Git page (issue 80): what changed, the open pull requests with their checks and review, and the issues
// assigned to you. Reading marks nothing seen; Mark seen does. Every write speaks as you on GitHub, so it is confirmed.
const CHECK_TAG = { pass: ['ok', 'checks passing'], fail: ['failed', 'checks failing'], pending: ['medium', 'checks running'], none: ['', 'no checks'] };
const REVIEW_TAG = { APPROVED: ['ok', 'approved'], CHANGES_REQUESTED: ['failed', 'changes asked'], REVIEW_REQUIRED: ['medium', 'waiting for review'] };
const writeBox = (id, label, buttons) => {
  const box = el('textarea', { id, name: 'text', rows: '2', autocomplete: 'off' });
  return el('details', {}, el('summary', { text: label }), el('label', { for: id, text: label }, box), el('div', { class: 'row' }, ...buttons(box)));
};
// Only a GitHub address becomes a link; anything else stays plain text.
const ghLink = (url, text) => String(url || '').startsWith('https://github.com/') ? el('a', { href: url, text }) : el('span', { text });
const confirmed = (question, fn) => run(() => { if (!confirm(question)) throw new Error('you did not confirm'); return fn(); });
// Governance on the Quality page (issue 56): the rules for a folder, the instruction files agents read, what validate
// finds, which rules protect a path, and Fix, which shows its diff before anything is written.
async function governanceCard() {
  let g;
  try { g = await get('governance'); } catch (err) { return el('article', { class: 'card' }, el('h2', { text: 'Governance' }), empty('Not read: ' + err.message)); }
  if (!g.installed) return null;
  const pathBox = el('input', { id: 'gov-path', name: 'path', autocomplete: 'off', placeholder: 'src/index.ts' });
  const protects = el('div', {});
  const plan = el('div', {});
  const showPlan = (changes) => plan.replaceChildren(...changes.map((c) => el('details', { open: '' }, el('summary', { text: c.file + ': ' + c.summary.join('; ') }), el('pre', { text: c.diff.join('\\n') }))));
  return el('article', { class: 'card', 'aria-labelledby': 'gov-h' },
    el('h2', { id: 'gov-h', text: 'Governance' }),
    g.problems.length
      ? el('ul', {}, ...g.problems.map((p) => el('li', { class: 'failed', text: p.file + ':' + p.line + ' ' + p.rule + ': ' + p.message + (p.fixable ? ' (Fix can mend this)' : '') })))
      : el('p', { class: 'ok', text: 'Validate finds nothing wrong in the rules or the instruction files.' }),
    el('details', {}, el('summary', { text: 'Rules (' + g.rules.length + ')' }), el('ul', {}, ...g.rules.map((r) => el('li', { text: r.id + (r.why ? ': ' + r.why : '') })))),
    el('details', {}, el('summary', { text: 'Instruction files (' + g.files.length + ')' }), el('ul', {}, ...g.files.map((f) => el('li', { text: f.path + ' (' + f.kind + ', ' + f.lines + ' lines)' })))),
    el('label', { for: 'gov-path', text: 'Which rules protect a path' }), pathBox,
    el('div', { class: 'row' }, el('button', { type: 'button', text: 'Check the path', onclick: async () => {
      try {
        const r = await get('governance?path=' + encodeURIComponent(pathBox.value.trim()));
        protects.replaceChildren(r.protects.length ? el('ul', {}, ...r.protects.map((x) => el('li', { text: x.id + ': ' + x.why + ' Instead: ' + x.instead }))) : empty('No rule protects that path.'));
      } catch (err) { protects.replaceChildren(empty('Not read: ' + err.message)); }
    } })),
    protects,
    el('div', { class: 'row' },
      el('button', { type: 'button', text: 'Show what Fix would change', onclick: run(async () => { const r = await act('governance-plan', { op: 'fix' }); showPlan(r.changes); return r; }) }),
      el('button', { type: 'button', text: 'Fix', onclick: confirmed('Write the fix to the rules files? It changes the rules agents follow.', () => act('governance-apply', { op: 'fix', confirm: true })) })),
    plan,
    el('p', { class: 'muted', text: 'Adding a rule or an instruction line is POST /api/action/governance-plan, then governance-apply, or governance add and governance instruction in the terminal.' }));
}

async function gitHubCards() {
  let g;
  try { g = await get('github'); } catch (err) { return [el('article', { class: 'card' }, el('h2', { text: 'GitHub' }), empty('Not read: ' + err.message))]; }
  if (!g.pulls) return [el('article', { class: 'card' }, el('h2', { text: 'GitHub' }), empty('Pull requests are not shown: ' + (g.error || 'they need the gh program, signed in to GitHub') + '.'))];
  const cards = [];
  if (g.updates && g.updates.length) {
    cards.push(el('article', { class: 'card', 'aria-labelledby': 'gh-news' },
      el('h2', { id: 'gh-news', text: g.first ? 'Where your pull requests stand' : 'New since you last looked' }),
      el('ul', {}, ...g.updates.map((u) => el('li', { class: u.kind === 'check-failed' ? 'failed' : '', text: '#' + u.number + ' ' + u.text + ': ' + u.title }))),
      el('div', { class: 'row' }, el('button', { type: 'button', text: 'Mark seen', onclick: run(() => act('pr-updates-seen', {})) }))));
  }
  cards.push(el('article', { class: 'card', 'aria-labelledby': 'gh-pulls' },
    el('h2', { id: 'gh-pulls', text: 'Open pull requests (' + g.pulls.length + ')' }),
    ...(g.pulls.length ? g.pulls.map((p) => {
      const c = CHECK_TAG[p.checks] || CHECK_TAG.none;
      const r = REVIEW_TAG[p.review];
      return el('section', { 'aria-labelledby': 'pr-' + p.number },
        el('h3', { id: 'pr-' + p.number }, ghLink(p.url, '#' + p.number + ' ' + p.title)),
        el('div', { class: 'tags' }, el('span', { text: p.isDraft ? 'draft' : 'open' }), el('span', { text: p.headRefName }), el('span', { class: c[0], text: c[1] }), r ? el('span', { class: r[0], text: r[1] }) : null),
        writeBox('prc-' + p.number, 'Comment or review #' + p.number, (box) => [
          el('button', { type: 'button', text: 'Comment', onclick: confirmed('Comment on pull request #' + p.number + ' as you?', () => act('pr-comment', { number: p.number, text: box.value, confirm: true })) }),
          el('button', { type: 'button', text: 'Approve', onclick: confirmed('Approve pull request #' + p.number + ' as you?', () => act('pr-review', { number: p.number, verdict: 'approve', text: box.value, confirm: true })) }),
          el('button', { type: 'button', text: 'Ask for changes', onclick: confirmed('Ask for changes on pull request #' + p.number + ' as you?', () => act('pr-review', { number: p.number, verdict: 'changes', text: box.value, confirm: true })) }),
        ]));
    }) : [empty('None are open.')])));
  if (g.issues) {
    cards.push(el('article', { class: 'card', 'aria-labelledby': 'gh-issues' },
      el('h2', { id: 'gh-issues', text: 'Issues assigned to you (' + g.issues.length + ')' }),
      ...(g.issues.length ? g.issues.map((i) => el('section', { 'aria-labelledby': 'is-' + i.number },
        el('h3', { id: 'is-' + i.number }, ghLink(i.url, '#' + i.number + ' ' + i.title)),
        writeBox('isc-' + i.number, 'Comment on or close #' + i.number, (box) => [
          el('button', { type: 'button', text: 'Comment', onclick: confirmed('Comment on issue #' + i.number + ' as you?', () => act('issue-comment', { number: i.number, text: box.value, confirm: true })) }),
          el('button', { type: 'button', text: 'Close as done', onclick: confirmed('Close issue #' + i.number + ' as done?', () => act('issue-close', { number: i.number, confirm: true })) }),
        ]))) : [empty('None are open.')])));
  }
  return cards;
}

const renders = {
  async people() {
    const { people } = await get('people');
    if (!people.length) return [empty('No employee registry yet. Add people with onecrew company people add.')];
    return people.map((p) => el('article', { class: 'card', 'aria-labelledby': 'p-' + p.id },
      el('h2', { id: 'p-' + p.id, text: p.id + ' (' + p.login + ')' }),
      el('div', { class: 'tags' }, el('span', { text: p.position }), el('span', { text: p.department }), el('span', { text: p.authority }), el('span', { class: p.status === 'active' ? 'on' : 'needs', text: p.status }), p.manager ? el('span', { text: 'reports to ' + p.manager }) : null),
      el('p', { text: 'Teams: ' + (p.teams.join(', ') || 'none imported') }),
      Object.keys(p.access).length ? el('details', {}, el('summary', { text: 'May reach (' + Object.keys(p.access).length + ')' }), el('ul', {}, ...Object.entries(p.access).map(([r, a]) => el('li', { text: r + ': ' + a })))) : el('p', { class: 'muted', text: 'Reaches no repository.' }),
      p.heldBelow.length ? el('ul', {}, ...p.heldBelow.map((h) => el('li', { class: 'medium', text: 'Held below GitHub: ' + h }))) : null,
      p.onboarding ? el('p', { class: p.onboarding.done ? 'ok' : 'medium', text: p.onboarding.done ? 'Onboarded ' + when(p.onboarding.at) + ' by ' + p.onboarding.by : 'Onboarding started ' + when(p.onboarding.since) + ', not complete: onecrew company people onboard ' + p.id + ' --as <id>' }) : null));
  },
  async decisions() {
    const { decisions, signInRequired } = await get('decisions');
    if (!decisions.length) return [empty('No decisions recorded. Propose one with onecrew company decision propose.')];
    return decisions.map((d) => {
      const open = d.state === 'proposed' || d.state === 'historical_unverified' || d.state === 'stale';
      const card = el('article', { class: 'card', 'aria-labelledby': 'd-' + d.id },
        el('h2', { id: 'd-' + d.id, text: d.id + ': ' + d.title }),
        el('div', { class: 'tags' }, el('span', { text: d.action }), el('span', { class: open ? 'medium' : d.state === 'approved' ? 'ok' : '', text: d.state }), el('span', { text: 'proposed by ' + d.proposedBy + (d.proposerKind === 'agent' ? ' (agent)' : '') }), el('span', { text: when(d.proposedAt) })),
        d.artifact ? el('p', { text: 'About: ' + d.artifact }) : null,
        d.sources.length ? el('p', { class: 'muted', text: 'Sources: ' + d.sources.join(', ') }) : null,
        d.approval ? el('p', { text: 'Approved by ' + d.approval.by + (d.approval.authority ? ' as ' + d.approval.authority : '') + ', ' + when(d.approval.at) + ': ' + d.approval.reason }) : null,
        d.rejection ? el('p', { text: 'Rejected by ' + d.rejection.by + ', ' + when(d.rejection.at) + ': ' + d.rejection.reason }) : null,
        d.state === 'stale' ? el('p', { class: 'medium', text: 'The file it approved has changed since, so it needs approving again.' }) : null,
        d.approvers.length ? el('p', { class: 'muted', text: 'May be approved by ' + d.approvers.join(' or ') + '.' }) : null);
      if (!open) return card;
      const reason = el('input', { id: 'why-' + d.id, name: 'reason', autocomplete: 'off' });
      const by = el('input', { id: 'by-' + d.id, name: 'by', autocomplete: 'off' });
      const body = () => ({ id: d.id, reason: reason.value, ...(signInRequired ? {} : { by: by.value }) });
      card.append(el('div', { class: 'row' },
        signInRequired ? el('p', { class: 'muted', text: 'You decide as your GitHub sign-in on this computer.' }) : el('label', { for: 'by-' + d.id, text: 'Decided by (your employee id, or me)' }, by),
        el('label', { for: 'why-' + d.id, text: 'Reason' }, reason)),
        el('div', { class: 'row' },
          el('button', { class: 'primary', type: 'button', text: 'Approve', onclick: confirmed('Approve ' + d.id + ' (' + d.action + ')? What it approves can then be carried out.', () => act('decision-approve', { ...body(), confirm: true })) }),
          el('button', { type: 'button', text: 'Reject', onclick: run(() => act('decision-reject', body())) })));
      return card;
    });
  },
  async inbox() {
    // Whose inbox: the person's, or the notes other roles sent one role.
    const whose = new URLSearchParams(location.search).get('role') || '';
    const { roles } = await get('roles');
    const pick = el('select', { id: 'whose', onchange: () => { location.search = pick.value ? '?role=' + encodeURIComponent(pick.value) : ''; } });
    pick.append(el('option', { value: '', text: 'Yours' }));
    for (const r of roles) { const o = el('option', { value: r.name, text: 'Notes to the ' + r.title }); if (r.name === whose) o.selected = true; pick.append(o); }
    const filter = el('p', { class: 'row' }, el('label', { for: 'whose', text: 'Inbox ' }), pick);
    const { items, hub } = await getPage(whose ? 'inbox?role=' + encodeURIComponent(whose) : 'inbox');
    // Items from other workspaces in the scope, read from the hub; they are answered in their own workspace or on the phone.
    const others = fromHub(hub, hub ? hub.items.map((it) => el('article', { class: 'card' },
      el('h2', { text: it.title }),
      el('div', { class: 'tags' }, el('span', { class: it.severity, text: it.severity }), el('span', { text: it.kind }), el('span', { text: 'from ' + it.role }), el('span', { text: it.workspace }), el('span', { text: it.status })),
      el('p', { class: 'muted', text: 'Answer it in ' + it.workspace + ' or on your phone.' }))) : []);
    if (!items.length) return [filter, ...(others.length ? others : [empty(whose ? 'No notes wait for this role.' : 'Nothing needs you right now. Roles you turn on report here.')])];
    return [filter, ...others, ...items.map((it) => {
      const reason = el('input', { id: 'why-' + it.id, name: 'reason', autocomplete: 'off' });
      const card = el('article', { class: 'card', 'aria-labelledby': 'h-' + it.id },
        el('h2', { id: 'h-' + it.id, text: it.title }),
        el('div', { class: 'tags' }, el('span', { class: it.severity, text: it.severity }), el('span', { text: it.kind }), el('span', { text: 'from ' + it.role }), it.to ? el('span', { text: 'to ' + it.to }) : null, it.by ? el('span', { text: 'answered by ' + it.by }) : null, el('span', { text: it.status }), el('span', { text: when(it.updatedAt) })),
        ...(it.text || []).map((l) => el('p', { text: l })),
        it.finding && it.finding.detail ? el('p', { text: it.finding.detail }) : null,
        it.finding && it.finding.evidence.length ? el('details', {}, el('summary', { text: 'Evidence (' + it.finding.evidence.length + ')' }), el('ul', {}, ...it.finding.evidence.map((e) => el('li', { text: e.source + ': ' + e.ref })))) : null,
        it.wouldWrite.length ? el('details', {}, el('summary', { text: 'What approving writes' }), el('pre', { text: it.wouldWrite.join('\\n') })) : null,
        it.result ? el('p', { class: 'muted', text: it.result }) : null);
      const actions = el('div', { class: 'row' });
      // A role with owners takes answers only from someone with one of their profiles; the server checks who.
      const asId = el('input', { id: 'by-' + it.id, name: 'by', autocomplete: 'off' });
      const prof = el('select', { id: 'auth-' + it.id, name: 'authority' }, ...(it.owners || []).map((p) => el('option', { value: p, text: p })));
      const who = () => it.owners ? { by: asId.value, authority: prof.value } : {};
      if (it.owners && (it.status === 'open' || it.status === 'failed')) {
        actions.append(el('label', { for: 'by-' + it.id, text: 'Answered by (your employee id)' }, asId));
        actions.append(el('label', { for: 'auth-' + it.id, text: 'As (' + it.owners.join(' or ') + ')' }, prof));
      }
      if (it.kind === 'review' && (it.status === 'open' || it.status === 'failed')) {
        actions.append(el('button', { class: 'primary', type: 'button', text: 'Approve and write', onclick: run(() => {
          if (!confirm('Approve ' + it.id + '? ' + (it.wouldWrite[0] || 'It is written once.'))) throw new Error('you did not confirm');
          return act('inbox-approve', { id: it.id, confirm: true, ...who() });
        }) }));
      }
      if (it.status === 'open' || it.status === 'failed') {
        actions.append(el('label', { for: 'why-' + it.id, text: 'Why reject it (the role learns from this)' }, reason));
        actions.append(el('button', { type: 'button', text: 'Reject', onclick: run(() => act('inbox-reject', { id: it.id, reason: reason.value, ...who() })) }));
        const back = el('input', { id: 'back-' + it.id, name: 'back', maxlength: '200', autocomplete: 'off' });
        actions.append(el('label', { for: 'back-' + it.id, text: 'What to fix (sent to ' + it.role + ', 200 characters at most)' }, back));
        actions.append(el('button', { type: 'button', text: 'Send back', onclick: run(() => act('inbox-return', { id: it.id, reason: back.value, ...who() })) }));
      }
      actions.append(el('button', { type: 'button', text: 'Ignore', onclick: run(() => act('inbox-ignore', { id: it.id, ...who() })) }));
      if (it.status === 'open') actions.append(el('button', { type: 'button', text: 'Acknowledge', onclick: run(() => act('inbox-done', { id: it.id, ...who() })) }));
      card.append(actions);
      return card;
    })];
  },
  async projects() {
    const { projects, entries } = await get('status');
    if (!projects.length) return [empty('No projects found in this workspace. Run setup: the Setup page, or onecrew setup in a terminal.')];
    return projects.map((p) => {
      const e = entries.find((x) => x.name === p.name);
      const state = e ? e.state : 'stopped';
      const running = state === 'running';
      const log = el('pre', { id: 'log-' + p.name, 'aria-live': 'off', text: '' });
      const logs = el('details', { ontoggle: async (ev) => {
        if (!ev.target.open) return;
        log.textContent = 'Loading.';
        try { const { lines } = await get('logs?n=200&name=' + encodeURIComponent(p.name)); log.textContent = lines.length ? lines.join('\\n') : 'Nothing printed yet.'; } catch (err) { log.textContent = 'Not read: ' + err.message; }
      } }, el('summary', { text: 'Logs (last 200 lines)' }), log);
      const actions = el('div', { class: 'row' });
      if (!running) actions.append(el('button', { class: 'primary', type: 'button', text: 'Start', onclick: run(() => act('start', { project: p.name })) }));
      if (running) {
        actions.append(el('button', { type: 'button', text: 'Restart', onclick: run(() => {
          if (!confirm('Restart ' + p.name + '? It is stopped first.')) throw new Error('you did not confirm');
          return act('restart', { project: p.name, confirm: true });
        }) }));
        actions.append(el('button', { type: 'button', text: 'Stop', onclick: run(() => {
          if (!confirm('Stop ' + p.name + '?')) throw new Error('you did not confirm');
          return act('stop', { names: [p.name], confirm: true });
        }) }));
      }
      return el('article', { class: 'card', 'aria-labelledby': 'p-' + p.name },
        el('h2', { id: 'p-' + p.name, text: p.name }),
        el('div', { class: 'tags' }, el('span', { class: running ? 'on' : state === 'lost' || (state === 'exited' && e.exitCode) ? 'failed' : '', text: state === 'exited' && e.exitCode ? 'exited with ' + e.exitCode : state }), el('span', { text: p.dir }), e && e.startedAt ? el('span', { text: 'since ' + when(e.startedAt) }) : null),
        actions, logs);
    });
  },
  async git() {
    const { status: s, log } = await get('git');
    const files = (title, list) => list.length ? el('details', {}, el('summary', { text: title + ' (' + list.length + ')' }), el('ul', {}, ...list.map((f) => el('li', { text: typeof f === 'string' ? f : f.path })))) : null;
    const where = el('article', { class: 'card' },
      el('h2', { text: s.branch || 'no branch (detached)' }),
      el('div', { class: 'tags' },
        el('span', { text: s.upstream ? 'tracks ' + s.upstream : 'no upstream' }),
        el('span', { class: s.behind ? 'medium' : '', text: s.ahead + ' ahead, ' + s.behind + ' behind' }),
        el('span', { class: s.clean ? 'ok' : 'medium', text: s.clean ? 'clean' : 'changes' }),
        s.operation ? el('span', { class: 'failed', text: s.operation + ' in progress' }) : null),
      files('Staged', s.staged), files('Changed, not staged', s.unstaged), files('New, not tracked', s.untracked), files('Conflicted', s.conflicted),
      el('div', { class: 'row' },
        el('button', { type: 'button', text: 'Pull', onclick: run(() => act('git-pull', {})) }),
        el('button', { type: 'button', text: 'Push', onclick: run(() => {
          if (!confirm('Push ' + s.branch + ' to the remote? The pull-request checks run first.')) throw new Error('you did not confirm');
          return act('git-push', { confirm: true });
        }) })));
    const message = el('textarea', { id: 'commit-message', name: 'message', rows: '3', autocomplete: 'off' });
    const all = el('input', { id: 'commit-all', type: 'checkbox' });
    const commit = el('article', { class: 'card' },
      el('h2', { text: 'Commit' }),
      el('label', { for: 'commit-message', text: 'Message: what the change does, then why' }, message),
      el('label', { for: 'commit-all', class: 'check' }, all, el('span', { text: 'Stage every tracked change first' })),
      el('div', { class: 'row' }, el('button', { class: 'primary', type: 'button', text: 'Commit', onclick: run(() => act('git-commit', { message: message.value, all: all.checked })) })));
    const history = el('article', { class: 'card' }, el('h2', { text: 'Recent commits' }),
      log.length ? el('ul', {}, ...log.map((c) => el('li', { text: c.hash + ' ' + c.date + ' ' + c.author + ': ' + c.subject }))) : empty('No commits yet.'));
    return [where, commit, history, ...(await gitHubCards())];
  },
  async work() {
    const { items, next } = await get('work');
    if (!items.length) return [empty('Nothing open in the work map. Add items in the terminal with work add.')];
    const ours = (it) => it.claim && it.claim.session === 'web';
    const tip = next && next.item ? el('p', { class: 'muted', text: 'Next: ' + next.item.id + ' ' + next.item.title }) : null;
    return [tip, ...items.map((it) => {
      const note = el('input', { id: 'note-' + it.id, name: 'note', autocomplete: 'off' });
      const why = el('input', { id: 'force-' + it.id, name: 'force', autocomplete: 'off' });
      const held = it.claim ? (ours(it) ? 'claimed here' : 'held by ' + it.claim.agent + ' ' + it.claim.session.slice(0, 8)) : 'not claimed';
      const actions = el('div', { class: 'row' });
      if (!it.claim) actions.append(el('button', { class: 'primary', type: 'button', text: 'Claim', onclick: run(() => act('work-claim', { id: it.id })) }));
      else if (!ours(it)) actions.append(el('button', { type: 'button', text: 'Take over', onclick: run(() => {
        if (!confirm(it.id + ' is ' + held + '. Take it over?')) throw new Error('you did not confirm');
        return act('work-claim', { id: it.id, take: true, confirm: true });
      }) }));
      actions.append(el('label', { for: 'note-' + it.id, text: 'Note on progress' }, note));
      actions.append(el('button', { type: 'button', text: 'Add note', onclick: run(() => act('work-note', { id: it.id, text: note.value })) }));
      actions.append(el('label', { for: 'force-' + it.id, text: 'Only if the checks cannot pass: why it is done anyway (recorded)' }, why));
      actions.append(el('button', { type: 'button', text: 'Mark done', onclick: run(() => act('work-done', { id: it.id, force: why.value })) }));
      return el('article', { class: 'card', 'aria-labelledby': 'w-' + it.id },
        el('h2', { id: 'w-' + it.id, text: it.id + ': ' + it.title }),
        el('div', { class: 'tags' }, el('span', { class: it.status === 'blocked' ? 'failed' : '', text: it.status }), el('span', { text: 'priority ' + it.priority }), el('span', { text: held }),
          it.dependsOn.length ? el('span', { text: 'waits on ' + it.dependsOn.join(', ') }) : null),
        it.blockedReason ? el('p', { class: 'needs', text: it.blockedReason }) : null,
        actions);
    })].filter(Boolean);
  },
  async agents() {
    const [{ sessions }, { approvals }, { rules }] = await Promise.all([get('sessions'), get('approvals'), get('rules')]);
    // Your own rules for agents, kept outside every repository: the same list as rules list and the deck's Context tab.
    const yours = el('article', { class: 'card', 'aria-labelledby': 'your-rules' },
      el('h2', { id: 'your-rules', text: 'Your rules (' + rules.length + ')' }),
      el('p', { class: 'muted', text: 'Instructions of yours that sessions started in OneCrew are told, kept outside every repository. The repository rules always come first. Add or change one in the terminal with rules.' }),
      rules.length ? el('ul', {}, ...rules.map((r) => el('li', {},
        el('span', { class: r.state === 'on' ? 'on' : 'muted', text: r.id + ' ' + r.state + ': ' }), el('span', { text: r.text }),
        el('span', { class: 'muted', text: ' (' + r.reach + (r.sets.length ? '; set ' + r.sets.join(', ') : '') + (r.until ? '; ' + r.until : '') + ')' }),
        r.state === 'expired' ? null : el('button', { type: 'button', text: r.state === 'on' ? 'Turn off' : 'Turn on', 'aria-label': (r.state === 'on' ? 'Turn off ' : 'Turn on ') + r.id, onclick: run(() => act('rule', { id: r.id, on: r.state !== 'on' })) })))) : empty('No rules yet. In the terminal: rules add "<text>".'));
    const asks = approvals.map((a, i) => el('article', { class: 'card', 'aria-labelledby': 'a-' + i },
      el('h2', { id: 'a-' + i, class: 'needs', text: 'Waiting for you: ' + a.tool }),
      el('div', { class: 'tags' }, a.here === false ? el('span', { class: 'medium', text: 'in ' + a.name }) : null, el('span', { text: a.provider }), el('span', { text: a.account }), a.tier ? el('span', { class: 'medium', text: a.tier }) : null, el('span', { text: 'session ' + a.session.slice(0, 8) })),
      a.detail ? el('pre', { text: a.detail }) : null,
      el('p', { class: 'muted', text: 'Remembering an answer, changing the request or stopping the session stay in the terminal.' }),
      el('div', { class: 'row' },
        el('button', { class: 'primary', type: 'button', text: 'Yes', onclick: run(() => {
          if (!confirm('Allow ' + a.tool + ' for this session' + (a.here === false ? ' in ' + a.name : '') + '?')) throw new Error('you did not confirm');
          return act('approve', { session: a.session, workspace: a.workspace, answer: 'yes', confirm: true });
        }) }),
        el('button', { type: 'button', text: 'No', onclick: run(() => act('approve', { session: a.session, workspace: a.workspace, answer: 'no', confirm: true })) }))));
    if (!sessions.length && !asks.length) return [empty('No agent sessions yet. Start one in the terminal with agent.'), yours];
    return [...asks, yours, ...sessions.map((s) => el('article', { class: 'card', 'aria-labelledby': 's-' + s.id },
      el('h2', { id: 's-' + s.id, text: s.title || s.provider + ' session' }),
      el('div', { class: 'tags' }, el('span', { class: s.state === 'running' ? 'on' : '', text: s.state }), el('span', { text: s.provider + ', ' + s.account }), el('span', { text: s.project === '.' ? 'the workspace' : s.project }),
        s.context.model ? el('span', { text: s.context.model }) : null, s.asks ? el('span', { class: 'needs', text: 'asks: ' + s.asks }) : null),
      s.context.asked ? el('p', { text: 'Asked: ' + s.context.asked }) : null,
      s.context.said ? el('p', { class: 'muted', text: 'Said: ' + s.context.said }) : null,
      s.agents.length ? el('ul', {}, ...s.agents.map((g) => el('li', { text: g.title + ': ' + g.state + ', ' + g.steps + ' steps' }))) : null,
      s.runs[0] && s.runs[0].changes ? el('details', {}, el('summary', { text: 'What its last request changed' }), el('pre', { text: s.runs[0].changes.join('\\n') }),
        ...(s.runs[0].files || []).map((f) => fileDiff(s.runs[0].id, f))) : null,
      s.changed.files.length ? el('details', {}, el('summary', { text: 'Uncommitted files in its folder (' + (s.changed.files.length + s.changed.more) + ')' }),
        el('p', { class: 'muted', text: 'Sessions that share a folder share this list. Open a file to see its diff against the last commit.' }),
        ...s.changed.files.map((f, i) => uncommittedDiff(s.id, f, (s.changed.paths || [])[i] || f.slice(3))),
        s.changed.more ? el('p', { class: 'muted', text: 'and ' + s.changed.more + ' more' }) : null) : null,
      s.resume ? el('div', { class: 'row' },
        el('p', { class: 'muted', text: 'Carry it on in the terminal: ' }), el('code', { text: s.resume }),
        el('button', { type: 'button', text: 'Copy the command', 'aria-label': 'Copy ' + s.resume, onclick: run(async () => { await navigator.clipboard.writeText(s.resume); return { said: 'Copied: ' + s.resume }; }) })) : null))];
  },
  async quality() {
    const { installed, verification: v, standards: k } = await get('quality');
    const l = v.latest;
    const state = el('article', { class: 'card' },
      el('h2', { text: 'Checks: ' + v.state }),
      v.stale ? el('p', { class: 'needs', text: 'Out of date: the files changed after this run. Run the checks again before trusting it.' }) : null,
      l ? el('p', { class: 'muted', text: l.counts.pass + ' passed, ' + l.counts.fail + ' failed, ' + l.counts.skip + ' skipped, ' + l.counts.blocked + ' blocked of ' + l.counts.total + ' (' + l.tier + ' tier, ' + when(l.at) + ')' }) : empty('No checks have been recorded yet.'),
      l && l.checks.some((c) => c.status !== 'pass') ? el('ul', {}, ...l.checks.filter((c) => c.status !== 'pass').map((c) => el('li', { class: c.status === 'fail' ? 'failed' : '', text: c.status + ' ' + c.category + ' ' + c.id + (c.reason ? ': ' + c.reason : '') }))) : null,
      l && l.failedOutput.length ? el('details', {}, el('summary', { text: 'Failed output' }), el('pre', { text: l.failedOutput.join('\\n\\n') })) : null,
      el('p', { class: 'muted', text: 'This says only that the checks listed passed. It does not show that every feature works.' }),
      installed ? el('div', { class: 'row' }, el('button', { class: 'primary', type: 'button', text: 'Run the fast checks', onclick: run(() => act('quality-record', {})) })) : el('p', { class: 'needs', text: 'No standards are set up here. Run setup: the Setup page, or onecrew setup in a terminal.' }));
    const kit = k.installed ? el('article', { class: 'card' }, el('h2', { text: 'Standards kit (' + k.preset + ')' }),
      el('ul', {}, ...k.rows.map((r) => el('li', { text: Object.values(r).filter((x) => typeof x === 'string').join(': ') })))) : null;
    const out = el('div', {}, el('p', { class: 'muted', text: 'Security, dependencies, secrets and repository hygiene. It takes a minute or more.' }));
    const audit = el('article', { class: 'card' }, el('h2', { text: 'Audit' }), out,
      el('div', { class: 'row' }, el('button', { type: 'button', text: 'Run the audit', onclick: async () => {
        out.replaceChildren(el('p', { class: 'muted', text: 'Running the audit.' }));
        try {
          const r = await get('audit');
          out.replaceChildren(el('ul', {}, ...r.rows.map((x) => el('li', { class: x.level === 'fail' ? 'failed' : x.level === 'warn' ? 'medium' : '', text: x.level + ' ' + x.label + (x.detail ? ' (' + x.detail + ')' : '') + (x.fix ? '. Fix: ' + x.fix : '') }))));
        } catch (e) { out.replaceChildren(el('p', { class: 'failed', text: 'Not read: ' + e.message })); }
      } })));
    return [state, kit, audit, await governanceCard()].filter(Boolean);
  },
  async releases() {
    const r = await get('releases');
    if (!r.repository) return [empty('This workspace is not a git repository, so there are no releases.')];
    const s = r.suggestion;
    const plan = el('article', { class: 'card' },
      el('h2', { text: 'Next version: ' + s.version }),
      el('p', { text: s.commits.length + ' commit(s) since ' + (s.since || 'the start') + '; ' + s.version + ' because ' + s.why + '.' }),
      ...s.notes.map((n) => el('p', { class: 'needs', text: n })),
      el('p', { class: 'muted', text: r.scheme.inUse + ' is in use; ' + r.scheme.recommended.scheme + ' is recommended, because ' + r.scheme.recommended.why + '.' }),
      s.commits.length ? el('details', {}, el('summary', { text: 'Commits (' + s.commits.length + ')' }), el('ul', {}, ...s.commits.map((c) => el('li', { text: c })))) : null,
      el('details', {}, el('summary', { text: 'How to number a release' }), el('pre', { text: r.guide })),
      el('p', { class: 'muted', text: 'Start it in the terminal: onecrew release plan' }));
    return [plan, ...r.open.map((x) => el('article', { class: 'card' },
      el('h2', { text: x.version + (x.kind === 'hotfix' ? ' (hotfix)' : '') }),
      el('div', { class: 'tags' }, x.branch ? el('span', { text: x.branch }) : null, el('span', { class: x.standing.tested ? 'ok' : '', text: x.standing.tested ? 'tested' : 'not tested' }),
        el('span', { class: x.standing.approved ? 'ok' : '', text: x.standing.approved ? 'approved' : 'not approved' }), el('span', { class: x.standing.published ? 'on' : '', text: x.standing.published ? 'published' : 'not published' }),
        x.last ? el('span', { text: x.last.what + ' ' + when(x.last.at) }) : null),
      el('p', { text: 'Next: ' + x.next.command }),
      el('p', { class: 'muted', text: x.next.why })))];
  },
  async settings() {
    const { settings, keys } = await get('settings');
    const shown = (v) => v === undefined || v === null ? '' : Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    const fixed = keys.filter((k) => !k.includes('<'));
    const rows = fixed.map((k) => {
      const input = el('input', { id: 'set-' + k, name: k, autocomplete: 'off', value: shown(settings[k]) });
      return el('div', { class: 'row' }, el('label', { for: 'set-' + k, text: k }, input),
        el('button', { type: 'button', text: 'Save', onclick: run(() => act('settings-set', { key: k, value: input.value })) }));
    });
    const key = el('input', { id: 'set-key', name: 'key', autocomplete: 'off', placeholder: 'reloadKeys.web' });
    const value = el('input', { id: 'set-value', name: 'value', autocomplete: 'off' });
    const other = el('article', { class: 'card' }, el('h2', { text: 'A project setting' }),
      el('p', { class: 'muted', text: 'reloadKeys.<project> takes reload,full keys; startOptions.<project> takes the extra start arguments.' }),
      el('div', { class: 'row' }, el('label', { for: 'set-key', text: 'Setting' }, key), el('label', { for: 'set-value', text: 'Value (empty clears it)' }, value),
        el('button', { type: 'button', text: 'Save', onclick: run(() => act('settings-set', { key: key.value, value: value.value })) })));
    const per = ['reloadKeys', 'startOptions'].flatMap((f) => Object.entries(settings[f] || {}).map(([p, v]) => el('li', { text: f + '.' + p + ' = ' + shown(v) })));
    return [el('article', { class: 'card' }, el('h2', { text: 'Workspace' }), el('p', { class: 'muted', text: 'An empty value clears the setting.' }), ...rows),
      per.length ? el('article', { class: 'card' }, el('h2', { text: 'Project settings now' }), el('ul', {}, ...per)) : null, other].filter(Boolean);
  },
  async briefings() {
    const { briefings, hub } = await getPage('briefings');
    const others = fromHub(hub, hub ? hub.briefings.map((b) => el('article', { class: 'card' }, el('h2', { text: b.title }), el('div', { class: 'tags' }, el('span', { text: b.role }), el('span', { text: b.workspace }), el('span', { text: b.read ? 'read' : 'unread' }), el('span', { text: when(b.at) })), ...b.lines.map((l) => el('p', { text: l })))) : []);
    if (!briefings.length) return others.length ? others : [empty('No briefings yet. A role that reports sends one each time it runs.')];
    return [...others, ...briefings.map((b) => el('article', { class: 'card' }, el('h2', { text: b.title }), el('div', { class: 'tags' }, el('span', { text: b.role }), el('span', { text: b.status }), el('span', { text: when(b.updatedAt) })), ...(b.text || []).map((l) => el('p', { text: l }))))];
  },
  async roles() {
    const { roles, refused, limits } = await get('roles');
    const names = ['title', 'detail', 'brief', 'line', 'questions', 'decisions', 'digest'];
    const shown = limits.error ? el('article', { class: 'card' }, el('h2', { class: 'refused', text: 'Limits' }), el('p', { text: limits.error }))
      : el('article', { class: 'card' }, el('h2', { text: 'Limits for every role' }), el('ul', {}, ...names.map((k) => el('li', { text: k + ' ' + limits.limits[k] + (limits.changed.includes(k) ? ' (changed by the company)' : '') }))));
    return [shown, ...roles.map((r) => el('article', { class: 'card' },
      el('h2', { text: r.title + ' (' + r.name + ')' }),
      el('div', { class: 'tags' }, el('span', { class: r.state, text: r.state === 'needs' ? 'needs a connection' : r.state }), el('span', { text: r.runner }), el('span', { text: r.cadence + (r.events.length ? ', and on ' + r.events.join(', ') : '') }), el('span', { text: r.origin })),
      el('p', { text: r.description }),
      r.behind ? el('p', { class: 'needs', text: 'This copy is ' + r.behind + '.' }) : null,
      ...r.needs.map((n) => el('p', { class: 'needs', text: 'It ' + n + '.' })),
      r.state === 'needs' ? null : el('div', { class: 'row' }, el('button', { type: 'button', class: r.state === 'on' ? '' : 'primary', text: r.state === 'on' ? 'Turn off' : 'Turn on', onclick: run(() => act('role', { name: r.name, on: r.state !== 'on' })) })))),
      ...refused.map((x) => el('article', { class: 'card' }, el('h2', { class: 'refused', text: 'Refused: ' + x.path }), el('p', { text: x.errors.join('; ') })))];
  },
  async connections() {
    const { connections } = await get('connections');
    return connections.map((c) => el('article', { class: 'card' },
      el('h2', { text: c.name }),
      el('div', { class: 'tags' }, el('span', { class: c.connected ? 'on' : '', text: c.connected ? 'connected' : 'not connected' }), el('span', { text: c.kind === 'source' ? 'roles read it' : 'roles write to it' }), c.viaGitHub ? el('span', { text: 'through your GitHub sign-in' }) : null),
      el('p', { class: 'muted', text: c.usedBy.length ? 'Used by: ' + c.usedBy.join(', ') : 'No role uses it yet.' }),
      el('div', { class: 'row' }, el('button', { type: 'button', text: c.connected ? 'Disconnect' : 'Connect', onclick: run(() => act('connection', { name: c.name, on: !c.connected })) }))));
  },
  async runs() {
    const { runs, spend, hub } = await getPage('roleruns');
    const totals = hub ? hub.spend.byRole.filter((s) => s.runs) : [];
    const others = fromHub(hub, hub ? [
      totals.length ? el('article', { class: 'card' }, el('h2', { text: 'This month, by role, in the other workspaces' }), el('ul', {}, ...totals.map((s) => el('li', { text: s.role + ': $' + s.spent.toFixed(2) + ', ' + s.runs + ' runs (' + s.ok + ' ok, ' + s.failed + ' failed, ' + s.refused + ' held by the budget)' })))) : null,
      ...hub.runs.map((r) => el('article', { class: 'card' }, el('h2', { text: r.role }), el('div', { class: 'tags' }, el('span', { class: r.outcome, text: r.outcome }), el('span', { text: r.workspace }), el('span', { text: 'started by ' + r.trigger }), el('span', { text: when(r.at) }), el('span', { text: r.findings + ' findings' }), el('span', { text: '$' + r.spent.toFixed(2) }))))].filter(Boolean) : []);
    if (!runs.length) return others.length ? others : [empty('No role has run yet. Turn one on in Roles.')];
    const used = spend.filter((s) => s.runs);
    const month = used.length ? el('article', { class: 'card' }, el('h2', { text: 'This month, by role' }), el('ul', {}, ...used.map((s) => el('li', { text: s.role + ': $' + s.spent.toFixed(2) + ' of $' + s.budget + ', ' + s.runs + ' runs (' + s.ok + ' ok, ' + s.failed + ' failed, ' + s.refused + ' held by the budget)' })))) : null;
    return [...others, month, ...runs.map((r) => el('article', { class: 'card' },
      el('h2', { text: r.role }),
      el('div', { class: 'tags' }, el('span', { class: r.outcome, text: r.outcome }), el('span', { text: 'started by ' + r.trigger }), el('span', { text: when(r.at) }), el('span', { text: r.findings + ' findings' }), el('span', { text: '$' + r.spent.toFixed(2) })),
      r.reason ? el('p', { text: r.reason }) : null))].filter(Boolean);
  },
};

async function scope() {
  const box = document.getElementById('scope');
  if (!box) return;
  try {
    const s = await get('scope');
    if (!s.choices.length) { box.replaceChildren(); return; }
    const pick = el('select', { id: 'scope-pick', onchange: run(() => act('scope', { scope: pick.value })) });
    for (const c of s.choices) { const o = el('option', { value: c, text: c }); if (c === s.scope) o.selected = true; pick.append(o); }
    box.replaceChildren(el('label', { for: 'scope-pick', text: 'Scope ' }), pick);
  } catch { box.replaceChildren(); }
}
let pageNote = '';
const getPage = async (name) => { const r = await get(name); pageNote = r.note || ''; return r; };

async function show() {
  scope();
  view.setAttribute('aria-busy', 'true');
  pageNote = '';
  try { const kids = await renders[page](); view.replaceChildren(...(pageNote ? [el('p', { class: 'muted', text: pageNote })] : []), ...kids); } catch (e) { view.replaceChildren(el('p', { class: 'failed', text: 'This page could not be read: ' + e.message })); }
  view.setAttribute('aria-busy', 'false');
}
// Keyboard: j moves to the next card, k to the one before, g to the first. Not while typing in a field, and not with a
// modifier; the arrow keys are left to scroll the page.
document.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
  const t = e.target;
  if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
  const step = e.key === 'j' ? 1 : e.key === 'k' ? -1 : e.key === 'g' ? 0 : null;
  if (step === null) return;
  const cards = [...view.querySelectorAll('article.card')];
  if (!cards.length) return;
  const at = cards.findIndex((c) => c.contains(document.activeElement));
  const next = cards[step === 0 ? 0 : Math.min(cards.length - 1, Math.max(0, at + step))];
  e.preventDefault();
  next.setAttribute('tabindex', '-1');
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
});
show();
`;

/** The pages' stylesheet and script; public code, served without a session like the terminal's assets. */
export function pagesAsset(path: string): { type: string; body: string } | undefined {
  if (path === '/pages.css') return { type: 'text/css', body: CSS };
  if (path === '/pages.js') return { type: 'text/javascript', body: JS };
  return undefined;
}
