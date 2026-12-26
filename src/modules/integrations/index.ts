/**
 * Integrations: bring work in from Linear and Jira, and send evidence out to GitHub pull requests and
 * Slack. Credentials come only from environment variables and are sent only to the service they belong to.
 *
 *   onecrew integrations linear import [--limit 50]          your open Linear issues into the work map
 *   onecrew integrations jira import --jql "<jql>"           Jira issues into the work map
 *   onecrew integrations github comment --pr N [--repo o/r]  post this change's evidence to a pull request
 *   onecrew integrations slack post [--text "..."]           post this change's evidence (or a text) to Slack
 *   onecrew integrations status                              which integrations are configured
 *
 * Environment: LINEAR_API_KEY; JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN; GITHUB_TOKEN (GITHUB_API_URL for
 * Enterprise); SLACK_WEBHOOK_URL. LINEAR_API_URL overrides the Linear endpoint (tests, proxies).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readJson } from '../../core/state.ts';
import { type Ctx, args, command, onecrewArgv, git, out, repoRoot, stateDir, table, UsageError, writeJson } from '../_shared/kit.ts';
import { changeBase, changeFingerprint, readLedger, verifyChain } from '../../core/evidence/ledger.ts';

interface Incoming {
  key: string;
  title: string;
  priority: number;
}

async function http(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(url, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), 'user-agent': 'onecrew-integrations', ...init.headers },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** Add items through the engine (`onecrew work add`), skipping ones imported before. */
function importItems(root: string, source: string, items: Incoming[]): { added: number; skipped: number } {
  const file = join(stateDir(root, 'integrations'), 'imported.json');
  const seen = readJson<Record<string, string>>(file, {});
  const c = onecrewArgv();
  let added = 0;
  for (const it of items) {
    const key = `${source}:${it.key}`;
    if (seen[key]) continue;
    const r = spawnSync(c.cmd, [...c.pre, 'work', 'add', `[${it.key}] ${it.title}`.slice(0, 150), '--priority', String(Math.min(3, Math.max(0, it.priority))), '--label', source, '--json'], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) throw new Error(`onecrew work add failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    let id = 'added';
    try {
      id = (JSON.parse(r.stdout) as { id?: string }).id ?? id;
    } catch {
      /* text output */
    }
    seen[key] = id;
    added++;
  }
  writeJson(file, seen);
  return { added, skipped: items.length - added };
}

function evidenceSummary(root: string): string {
  const base = changeBase(root);
  const fp = changeFingerprint(root, base);
  const all = readLedger(root);
  const chain = verifyChain(all);
  const mine = all.filter((e) => e.change === fp.change && e.base === base);
  const gates = mine.filter((e) => e.kind === 'gates').at(-1);
  const approval = mine.filter((e) => e.kind === 'approval').at(-1);
  const review = mine.filter((e) => e.kind === 'review').at(-1);
  const lines = [`**onecrew evidence** for change \`${fp.change.slice(0, 12)}\` (${fp.files.length} files, HEAD \`${fp.head.slice(0, 10)}\`)`, ''];
  if (!gates) lines.push('- No gates have run on this exact change (`onecrew verify run`).');
  else {
    lines.push(`- Gates ${gates.ok ? 'passed' : 'FAILED'} (evidence #${gates.seq}, ${gates.at.slice(0, 16)} UTC)${gates.override ? `, override: ${gates.override}` : ''}`);
    for (const g of gates.gates ?? []) lines.push(`  - ${g.name}: ${g.code === 0 ? 'pass' : `exit ${g.code}`} in ${(g.ms / 1000).toFixed(1)}s`);
    for (const f of gates.findings ?? []) lines.push(`  - integrity ${f.severity}: ${f.rule} in ${f.file}`);
  }
  if (review) lines.push(`- Independent review: ${review.ok ? 'approve' : 'changes requested'} (#${review.seq})`);
  lines.push(approval ? `- Approved by ${approval.by} (#${approval.seq})` : '- Not approved yet.');
  lines.push(`- Ledger: ${all.length} entries, chain ${chain.ok ? 'intact' : 'BROKEN'}.`);
  return lines.join('\n');
}

function githubRepo(root: string, given?: string): string {
  if (given) return given;
  const url = git(root, ['remote', 'get-url', 'origin'], { allowFail: true }).trim();
  const m = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url);
  if (!m) throw new Error('cannot tell the GitHub repository from origin; pass --repo owner/name');
  return m[1]!;
}

export function activate(ctx: Ctx): void {
  command(ctx, 'linear', 'linear import: your open Linear issues into the work map', async (argv) => {
    const p = args(argv, [], ['limit']);
    if (p.pos[0] !== 'import') throw new UsageError('linear import [--limit 50]');
    const limit = Math.min(250, p.num('limit') ?? 50);
    const r = await http(process.env.LINEAR_API_URL ?? 'https://api.linear.app/graphql', {
      headers: { authorization: need('LINEAR_API_KEY') },
      body: { query: `query { viewer { assignedIssues(first: ${limit}, filter: { state: { type: { nin: ["completed", "canceled"] } } }) { nodes { identifier title priority } } } }` },
    });
    const nodes = r.json?.data?.viewer?.assignedIssues?.nodes;
    if (r.status !== 200 || !Array.isArray(nodes)) throw new Error(`Linear answered ${r.status}: ${r.text.slice(0, 200)}`);
    // Linear priority: 0 none, 1 urgent .. 4 low. The work map: 0 most urgent .. 3 least.
    const items: Incoming[] = nodes.map((n: { identifier: string; title: string; priority: number }) => ({ key: n.identifier, title: n.title, priority: n.priority ? n.priority - 1 : 2 }));
    const res = importItems(repoRoot(), 'linear', items);
    out(`Linear: ${res.added} added to the work map, ${res.skipped} already imported.`);
    return 0;
  });

  command(ctx, 'jira', 'jira import --jql "<jql>": Jira issues into the work map', async (argv) => {
    const p = args(argv, [], ['jql', 'limit']);
    if (p.pos[0] !== 'import' || !p.str('jql')) throw new UsageError('jira import --jql "<jql>" [--limit 50]');
    const base = need('JIRA_BASE_URL').replace(/\/$/, '');
    if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(base)) throw new Error('JIRA_BASE_URL must be https');
    const auth = Buffer.from(`${need('JIRA_EMAIL')}:${need('JIRA_API_TOKEN')}`).toString('base64');
    const q = new URLSearchParams({ jql: p.str('jql')!, fields: 'summary,priority', maxResults: String(Math.min(100, p.num('limit') ?? 50)) });
    const r = await http(`${base}/rest/api/3/search/jql?${q}`, { headers: { authorization: `Basic ${auth}` } });
    const issues = r.json?.issues;
    if (r.status !== 200 || !Array.isArray(issues)) throw new Error(`Jira answered ${r.status}: ${r.text.slice(0, 200)}`);
    const rank: Record<string, number> = { highest: 0, high: 1, medium: 2, low: 3, lowest: 3 };
    const items: Incoming[] = issues.map((i: { key: string; fields: { summary: string; priority?: { name?: string } } }) => ({ key: i.key, title: i.fields.summary, priority: rank[(i.fields.priority?.name ?? 'medium').toLowerCase()] ?? 2 }));
    const res = importItems(repoRoot(), 'jira', items);
    out(`Jira: ${res.added} added to the work map, ${res.skipped} already imported.`);
    return 0;
  });

  command(ctx, 'github', 'github comment --pr N: post this change\'s evidence to a pull request', async (argv) => {
    const p = args(argv, [], ['pr', 'repo']);
    const pr = p.num('pr');
    if (p.pos[0] !== 'comment' || !pr || !Number.isInteger(pr)) throw new UsageError('github comment --pr <number> [--repo owner/name]');
    const root = repoRoot();
    const repo = githubRepo(root, p.str('repo'));
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError('--repo owner/name');
    const api = (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, '');
    const r = await http(`${api}/repos/${repo}/issues/${pr}/comments`, { headers: { authorization: `Bearer ${need('GITHUB_TOKEN')}`, 'x-github-api-version': '2022-11-28' }, body: { body: evidenceSummary(root) } });
    if (r.status !== 201) throw new Error(`GitHub answered ${r.status}: ${r.text.slice(0, 200)}`);
    out(`Evidence posted: ${r.json?.html_url ?? `${repo}#${pr}`}`);
    return 0;
  });

  command(ctx, 'slack', 'slack post: post this change\'s evidence (or --text) to a Slack channel', async (argv) => {
    const p = args(argv, [], ['text']);
    if (p.pos[0] !== 'post') throw new UsageError('slack post [--text "..."]');
    const hook = need('SLACK_WEBHOOK_URL');
    if (!/^https:\/\/hooks\.slack\.com\//.test(hook) && !/^http:\/\/127\.0\.0\.1[:/]/.test(hook)) throw new Error('SLACK_WEBHOOK_URL must be a https://hooks.slack.com/ incoming webhook');
    const text = p.str('text') ?? evidenceSummary(repoRoot()).replace(/\*\*/g, '*');
    const r = await http(hook, { body: { text } });
    if (r.status !== 200) throw new Error(`Slack answered ${r.status}: ${r.text.slice(0, 200)}`);
    out('Posted to Slack.');
    return 0;
  });

  command(ctx, 'status', 'which integrations are configured (by variable name; values are never shown)', () => {
    const rows = [['integration', 'configured', 'needs']];
    const has = (...v: string[]) => (v.every((x) => process.env[x]) ? 'yes' : 'no');
    rows.push(['linear', has('LINEAR_API_KEY'), 'LINEAR_API_KEY']);
    rows.push(['jira', has('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN'), 'JIRA_BASE_URL JIRA_EMAIL JIRA_API_TOKEN']);
    rows.push(['github', has('GITHUB_TOKEN'), 'GITHUB_TOKEN']);
    rows.push(['slack', has('SLACK_WEBHOOK_URL'), 'SLACK_WEBHOOK_URL']);
    out(table(rows));
    return 0;
  });
}
