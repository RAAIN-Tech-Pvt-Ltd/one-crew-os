/** The sessions part of the status page: a row per agent session, opening to its agents, context and changed files. */
export const SESSIONS_SCRIPT = `
const sessionsBox = document.getElementById('sessions');
// Which sessions are open and on which tab, kept in this browser so a reload or a return opens the same panels.
const SAVED = 'onecrew.sessions.open';
const openRows = new Map((() => { try { return JSON.parse(localStorage.getItem(SAVED) || '[]'); } catch { return []; } })());
const saveRows = () => { try { localStorage.setItem(SAVED, JSON.stringify([...openRows])); } catch { /* a browser that keeps nothing still works */ } };
const diffs = new Map();
const TABS = ['agents', 'context', 'changed files', 'plan', 'activity', 'verification', 'usage'];
let sessionFilter = '';
const items = (list, none) => list.length ? '<ul>' + list.map(x => '<li>' + x + '</li>').join('') + '</ul>' : '<p class="muted">' + none + '</p>';
const runTab = (s, tab) => {
  const run = s.runs[0];
  if (!run) return '<p class="muted">no recorded request yet.</p>';
  if (tab === 'plan') return items(run.plan.map(t => esc(t.status.replace('_', ' ')) + ': ' + esc(t.title)), 'this request has no task list.');
  if (tab === 'activity') return '<p class="muted">' + esc(run.state) + ': ' + esc(run.request) + '</p>' + items(run.steps.map(x => '<code>' + esc(x) + '</code>'), 'no tool calls recorded.');
  if (tab === 'verification') return items(run.tests.map(t => (t.ok ? 'passed: ' : 'failed: ') + '<code>' + esc(t.command) + '</code>'), 'no test run was recorded.') + items(run.refused.map(t => 'refused: ' + esc(t)).concat(run.errors.map(e => 'error: ' + esc(e))), 'no refusals or errors.');
  return '<table><tr><th>request</th><th>state</th><th>seconds</th><th>tokens in / out</th><th>cost</th></tr>' + s.runs.map(r => '<tr><td>' + esc(r.request) + '</td><td>' + esc(r.state) + '</td><td>' + esc(r.seconds ?? '') + '</td><td>' + esc(r.tokens.input + ' / ' + r.tokens.output) + '</td><td>' + (r.costUsd === undefined ? 'not reported' : '$' + esc(r.costUsd.toFixed(4)) + ' (estimate)') + '</td></tr>').join('') + '</table>';
};
const panel = (s, tab) => {
  if (['plan', 'activity', 'verification', 'usage'].includes(tab)) return runTab(s, tab);
  if (tab === 'agents') return '<table><tr><th>agent</th><th>state</th><th>steps</th></tr><tr><td>' + esc(s.provider) + ' (the session)</td><td>' + esc(s.state) + '</td><td></td></tr>' + s.agents.map(a => '<tr><td>' + esc(a.title) + '</td><td>' + esc(a.state) + '</td><td>' + esc(a.steps) + '</td></tr>').join('') + '</table>';
  if (tab === 'context') return '<table>' + [['model', s.context.model || 'not reported yet'], ['files', s.context.edits ? 'may edit' : 'read only'], ['carries on', s.context.carries || 'nothing'], ['does a task for', s.context.parent ? s.context.parent.id + ', ' + s.context.parent.why : 'nobody'], ['handed tasks to', (s.context.children || []).map(c => c.id + ' (' + c.provider + '), ' + c.why).join('; ') || 'nobody'], ['last asked', s.context.asked || 'nothing'], ['last said', s.context.said || 'nothing']].map(r => '<tr><td>' + r[0] + '</td><td>' + esc(r[1]) + '</td></tr>').join('') + '</table>';
  const c = s.changed;
  const last = s.runs[0];
  const recorded = last && last.changes ? '<p class="muted">what its last request changed, as <code>onecrew runs changes ' + esc(last.id) + '</code> prints it; <code>--file &lt;path&gt;</code> there shows the diff of one file</p><pre>' + esc(last.changes.join('\\n')) + '</pre>' : '';
  if (c.error) return recorded + '<p class="failed">changes could not be read: ' + esc(c.error) + '</p>';
  if (!c.files.length) return recorded + '<p class="muted">nothing uncommitted.</p>';
  return recorded + '<p class="muted">uncommitted in its folder; sessions sharing a folder share this list. Show a file for its diff against the last commit.</p><ul>' + c.files.map((f, i) => {
    const path = (c.paths || [])[i] || f.slice(3);
    const key = s.id + '\\u0000' + path;
    const shown = diffs.get(key);
    return '<li><button data-diff="' + esc(path) + '" data-of="' + esc(s.id) + '" aria-expanded="' + (shown !== undefined) + '">' + (shown !== undefined ? 'hide' : 'show') + '</button> <code>' + esc(f) + '</code>' + (shown !== undefined ? '<pre>' + esc(shown) + '</pre>' : '') + '</li>';
  }).join('') + (c.more ? '<li>and ' + esc(c.more) + ' more</li>' : '') + '</ul>';
};
const stopSession = async (entry) => {
  if (!confirm('Stop ' + entry + '?')) return;
  const info = await (await fetch('/api/session')).json();
  const r = await fetch('/api/action/stop', { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': info.csrf, 'idempotency-key': 'stop-' + Date.now() + '-' + Math.random().toString(36).slice(2) }, body: JSON.stringify({ names: [entry], confirm: true }) });
  if (!r.ok) alert('not stopped: ' + (await r.text()));
  loadSessions();
};
const loadSessions = () => fetch('/api/sessions').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const all = d.sessions ?? [];
  const list = all.filter(s => [s.id, s.provider, s.account, s.project, s.state, s.title].join(' ').toLowerCase().includes(sessionFilter.toLowerCase()));
  const typing = document.activeElement?.id === 'session-filter';
  sessionsBox.innerHTML = all.length ? '<h3>agent sessions</h3><p><input id="session-filter" placeholder="filter by title, project or state" aria-label="filter sessions" value="' + esc(sessionFilter) + '"></p><table><tr><th>session</th><th>agent</th><th>project</th><th>state</th><th>title</th><th></th></tr>' + list.map(s => {
    const tab = openRows.get(s.id);
    const tone = s.asks ? 'waiting' : s.state === 'failed' ? 'failed' : s.entry ? 'running' : 'stopped';
    return '<tr><td><button data-open="' + esc(s.id) + '" aria-expanded="' + !!tab + '">' + (tab ? '▾ ' : '▸ ') + esc(s.id) + '</button></td><td>' + esc(s.provider + '/' + s.account) + '</td><td>' + esc(s.project) + '</td><td class="' + tone + '">' + esc(s.state) + '</td><td>' + esc(s.title) + '</td><td>' + (s.entry ? '<button data-stop="' + esc(s.entry) + '">stop</button>' : '') + '</td></tr>'
      + (tab ? '<tr><td colspan="6">' + TABS.map(t => '<button data-tab="' + t + '" data-of="' + esc(s.id) + '" aria-pressed="' + (t === tab) + '">' + t + '</button>').join(' ') + panel(s, tab) + '</td></tr>' : '');
  }).join('') + '</table>' : '';
  const filter = sessionsBox.querySelector('#session-filter');
  if (filter) {
    filter.addEventListener('input', () => { sessionFilter = filter.value; loadSessions(); });
    if (typing) { filter.focus(); filter.setSelectionRange(filter.value.length, filter.value.length); }
  }
  for (const b of sessionsBox.querySelectorAll('button[data-open]')) b.addEventListener('click', () => { const id = b.getAttribute('data-open'); if (openRows.has(id)) openRows.delete(id); else openRows.set(id, 'agents'); saveRows(); loadSessions(); });
  for (const b of sessionsBox.querySelectorAll('button[data-tab]')) b.addEventListener('click', () => { openRows.set(b.getAttribute('data-of'), b.getAttribute('data-tab')); saveRows(); loadSessions(); });
  for (const b of sessionsBox.querySelectorAll('button[data-diff]')) b.addEventListener('click', async () => {
    const id = b.getAttribute('data-of');
    const path = b.getAttribute('data-diff');
    const key = id + '\\u0000' + path;
    if (diffs.has(key)) { diffs.delete(key); return loadSessions(); }
    diffs.set(key, 'loading');
    loadSessions();
    try {
      const r = await fetch('/api/sessions?id=' + encodeURIComponent(id) + '&file=' + encodeURIComponent(path));
      const d = r.ok ? await r.json() : null;
      diffs.set(key, d ? (d.diff || 'git shows no difference for this file.') + (d.truncated ? '\\n(cut short: run git diff in the terminal for the rest)' : '') : 'not read: ' + (await r.text()));
    } catch (err) { diffs.set(key, 'not read: ' + err.message); }
    loadSessions();
  });
  for (const b of sessionsBox.querySelectorAll('button[data-stop]')) b.addEventListener('click', () => stopSession(b.getAttribute('data-stop')));
}).catch(() => { /* the sessions view is optional */ });
loadSessions();
setInterval(loadSessions, 5000);
`;
