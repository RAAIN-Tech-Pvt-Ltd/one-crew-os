/**
 * What a company server shows and does on GitHub for the person signed in: pull requests, issues, test runs, workflows
 * and releases. It is what GitHub holds, never a copy of the code, so it needs no computer. The server asks with its own
 * GitHub sign-in, so every request is first held to the repositories the registry gives that person, and a change to the
 * ones they may write to. What it writes names the person, because GitHub shows the server's account. Merging and
 * reviewing stay on GitHub, under the person's own account.
 */
import { execFile } from 'node:child_process';
import { snapshot, type Permission, type Resolved } from '../company/people.ts';
import { inventory, reposOf } from '../company/repos.ts';
import { tree } from '../company/scopes.ts';
import { VERSION } from '../daemon/supervisor.ts';
import { QA_WORKFLOW, qaWorkflow, variables } from '../qa/ci.ts';
import { byTheTeam, CONTEXT, readNoted } from '../qa/pull.ts';
import { parseQaSettings } from '../qa/settings.ts';
import { chooseKind } from '../roles/github.ts';
import { ISSUE_TYPES, type IssueType } from '../roles/store.ts';

export type Gh = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>;

export const ghAsync: Gh = (method, path, body) => new Promise((ok, no) => {
  const p = execFile('gh', ['api', '-X', method, path, ...(body === undefined ? [] : ['--input', '-'])], { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => {
    if (e) return no(new Error(`GitHub refused ${method} ${path.split('?')[0]}: ${(err || out || e.message).trim().slice(0, 300)}`));
    try { ok(out.trim() ? JSON.parse(out) : {}); } catch { no(new Error('GitHub did not answer with data')); }
  });
  if (body !== undefined) p.stdin?.end(JSON.stringify(body));
});

const WRITES: readonly Permission[] = ['write', 'maintain', 'admin'];
const KEEP_MS = 30_000;
const SEVERITY = ['critical', 'high', 'medium', 'low'];
const cut = (v: unknown, n = 300): string => String(v ?? '').slice(0, n);
const link = (v: unknown): string => (typeof v === 'string' && v.startsWith('https://github.com/') ? v : 'https://github.com');
/** GitHub's answers: each field is read through `cut`, `link` or `Number`. */
type Row = Record<string, any>;

export class GitHubWork {
  private readonly root: string;
  private readonly gh: Gh;
  private readonly now: () => number;
  private readonly kept = new Map<string, { at: number; value: Promise<unknown> }>();
  constructor(o: { root: string; gh?: Gh; now?: () => number }) { this.root = o.root; this.gh = o.gh ?? ghAsync; this.now = o.now ?? Date.now; }

  /** The repositories this person may see here: their own, and every known one for those who run the company. */
  repos(p: Resolved): { repo: string; write: boolean }[] {
    const boss = p.employee.status === 'active' && (p.authority === 'company_owner' || p.authority === 'system_administrator');
    const known = new Map<string, string>();
    const add = (r: string): void => { if (!known.has(r.toLowerCase())) known.set(r.toLowerCase(), r); };
    Object.keys(p.access).forEach(add);
    if (boss) {
      for (const r of inventory(this.root)) if (!r.archived) add(r.fullName);
      for (const t of snapshot(this.root)?.teams ?? []) for (const r of t.repos) add(r.repo);
    }
    const mine = new Map(Object.entries(p.access).map(([r, a]) => [r.toLowerCase(), a]));
    return [...known].map(([k, repo]) => ({ repo, write: p.authority !== 'auditor' && (boss || WRITES.includes(mine.get(k)!)) })).sort((a, b) => a.repo.localeCompare(b.repo));
  }

  /** What GitHub shows only to those who may change a repository: its security alerts and releases not published yet. */
  private inside(p: Resolved, repo: string): boolean {
    return p.employee.status === 'active' && (p.authority === 'company_owner' || p.authority === 'system_administrator' || Object.entries(p.access).some(([r, a]) => r.toLowerCase() === repo.toLowerCase() && WRITES.includes(a)));
  }

  private allowed(p: Resolved, repo: unknown, write = false): string {
    const r = this.repos(p).find((x) => typeof repo === 'string' && x.repo.toLowerCase() === repo.toLowerCase());
    if (!r) throw new Error('That repository is not one your teams have.');
    if (write && !r.write) throw new Error(`You may read ${r.repo} and not change it.`);
    return r.repo;
  }

  private read<T>(path: string): Promise<T> {
    const have = this.kept.get(path);
    if (have && this.now() - have.at < KEEP_MS) return have.value as Promise<T>;
    const value = this.gh('GET', path);
    this.kept.set(path, { at: this.now(), value });
    // A refusal is asked again at once, and the list never grows without end.
    value.catch(() => this.kept.delete(path));
    if (this.kept.size > 200) this.kept.delete(this.kept.keys().next().value!);
    return value as Promise<T>;
  }
  private changed(repo: string): void { for (const k of [...this.kept.keys()]) if (k.startsWith(`repos/${repo}/`)) this.kept.delete(k); }

  async work(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name);
    const [pulls, issues] = await Promise.all([
      this.read<Row[]>(`repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`),
      this.read<Row[]>(`repos/${repo}/issues?state=open&sort=updated&per_page=100`),
    ]);
    return {
      pulls: pulls.map((x) => ({ number: Number(x.number), title: cut(x.title), by: cut(x.user?.login, 60), draft: x.draft === true, from: cut(x.head?.ref, 100), into: cut(x.base?.ref, 100), at: cut(x.updated_at, 30), url: link(x.html_url) })),
      issues: issues.filter((x) => !x.pull_request).map((x) => ({ number: Number(x.number), title: cut(x.title), by: cut(x.user?.login, 60), labels: (Array.isArray(x.labels) ? x.labels : []).map((l: Row) => cut(l?.name, 60)).slice(0, 6), at: cut(x.updated_at, 30), url: link(x.html_url) })),
    };
  }

  async checks(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name);
    const [runs, flows, about] = await Promise.all([
      this.read<Row>(`repos/${repo}/actions/runs?per_page=100`), this.read<Row>(`repos/${repo}/actions/workflows?per_page=100`), this.read<Row>(`repos/${repo}`),
    ]);
    return {
      branch: cut(about.default_branch, 100),
      runs: ((runs.workflow_runs ?? []) as Row[]).map((x) => ({ id: Number(x.id), name: cut(x.name, 100), title: cut(x.display_title), branch: cut(x.head_branch, 100), state: cut(x.status === 'completed' ? x.conclusion : x.status, 30), at: cut(x.created_at, 30), url: link(x.html_url) })),
      workflows: ((flows.workflows ?? []) as Row[]).filter((x) => x.state === 'active').map((x) => ({ id: Number(x.id), name: cut(x.name, 100) })),
    };
  }

  async releases(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name);
    const [all, about] = await Promise.all([this.read<Row[]>(`repos/${repo}/releases?per_page=30`), this.read<Row>(`repos/${repo}`)]);
    return {
      branch: cut(about.default_branch, 100),
      releases: all.filter((x) => x.draft !== true || this.inside(p, repo)).map((x) => ({ id: Number(x.id), tag: cut(x.tag_name, 100), name: cut(x.name || x.tag_name), draft: x.draft === true, prerelease: x.prerelease === true, by: cut(x.author?.login, 60), at: cut(x.published_at ?? x.created_at, 30), notes: cut(x.body, 4000), url: link(x.html_url) })),
    };
  }

  /** The products and projects of this person with their repositories: open work, the last check, the last release. */
  async projects(p: Resolved): Promise<object> {
    const mine = this.repos(p).map((r) => r.repo), key = `#projects ${mine.join(' ')}`, have = this.kept.get(key);
    if (have && this.now() - have.at < KEEP_MS) return have.value as Promise<object>;
    const value = this.readProjects(mine);
    this.kept.set(key, { at: this.now(), value });
    value.catch(() => this.kept.delete(key));
    return value;
  }
  private async readProjects(mine: string[]): Promise<object> {
    const about = new Map<string, object>();
    const ask = async (some: string[]): Promise<void> => {
      const q = some.map((r, i) => { const [o, n] = r.split('/'); return `r${i}:repository(owner:${JSON.stringify(o)},name:${JSON.stringify(n)}){url pushedAt pullRequests(states:OPEN){totalCount} issues(states:OPEN){totalCount} latestRelease{tagName url publishedAt} defaultBranchRef{target{... on Commit{committedDate statusCheckRollup{state}}}}}`; }).join(' ');
      try {
        const d = ((await this.gh('POST', 'graphql', { query: `query{${q}}` })) as Row).data ?? {};
        some.forEach((repo, i) => {
          const x = d[`r${i}`] as Row | null, commit = x?.defaultBranchRef?.target, state = commit?.statusCheckRollup?.state as string | undefined;
          about.set(repo, !x ? { repo, url: `https://github.com/${repo}`, problem: 'GitHub does not show it to this server.' } : {
            repo, url: link(x.url), pushed: cut(x.pushedAt, 30), pulls: Number(x.pullRequests?.totalCount ?? 0), issues: Number(x.issues?.totalCount ?? 0),
            ...(state ? { run: { state: state === 'SUCCESS' ? 'success' : state === 'FAILURE' || state === 'ERROR' ? 'failure' : 'pending', url: `${link(x.url)}/actions`, at: cut(commit.committedDate, 30) } } : {}),
            ...(x.latestRelease ? { release: { tag: cut(x.latestRelease.tagName, 100), url: link(x.latestRelease.url), at: cut(x.latestRelease.publishedAt, 30) } } : {}),
          });
        });
      } catch (e) {
        // One repository GitHub refuses fails the whole question, so each is then asked by itself.
        if (some.length > 1) await Promise.all(some.map((r) => ask([r])));
        else about.set(some[0]!, { repo: some[0], url: `https://github.com/${some[0]}`, problem: cut((e as Error).message, 200) });
      }
    };
    for (let i = 0; i < mine.length; i += 20) await ask(mine.slice(i, i + 20));
    const t = tree(this.root), byName = new Map(mine.map((r) => [r.toLowerCase(), r])), used = new Set<string>();
    const of = (names: string[]): object[] => [...new Set(names.map((n) => byName.get(n.toLowerCase())).filter((r): r is string => r !== undefined))].map((r) => { used.add(r); return about.get(r)!; });
    const units = t.implicit ? [] : t.projects.map((x) => ({ name: x.name, kind: x.parent ? `Project of ${t.products.find((y) => y.id === x.parent)?.name ?? x.parent}` : 'Project', repos: of([...(x.repos ?? []), ...reposOf(this.root, `project:${x.id}`).map((r) => r.fullName)]) }));
    const rest = mine.filter((r) => !used.has(r));
    return { projects: [...units, ...(rest.length ? [{ name: units.length ? 'Other repositories' : 'Repositories', kind: units.length ? 'Not part of a project yet' : 'Yours through your GitHub teams', repos: rest.map((r) => about.get(r)!) }] : [])] };
  }

  /** How healthy the main branch is, from what GitHub knows: the last run of each workflow, dependency alerts, protection. */
  async quality(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name), inside = this.inside(p, repo), about = await this.read<Row>(`repos/${repo}`), branch = cut(about.default_branch, 100) || 'main', at = encodeURIComponent(branch);
    const [runs, files, head, alerts] = await Promise.all([
      this.read<Row>(`repos/${repo}/actions/runs?branch=${at}&per_page=100`), this.read<Row[]>(`repos/${repo}/contents/`).catch(() => [] as Row[]), this.read<Row>(`repos/${repo}/branches/${at}`).catch((): Row => ({})),
      inside ? this.read<Row[]>(`repos/${repo}/dependabot/alerts?state=open&per_page=100`).catch(() => undefined) : undefined,
    ]);
    const last = new Map<string, Row>(), names = (Array.isArray(files) ? files : []).map((f) => String(f.name).toLowerCase());
    for (const r of (runs.workflow_runs ?? []) as Row[]) if (!last.has(String(r.name))) last.set(String(r.name), r);
    const has = (re: RegExp): boolean => names.some((n) => re.test(n));
    return {
      branch, protected: typeof head.protected === 'boolean' ? head.protected : null,
      checks: [...last.values()].map((r) => ({ name: cut(r.name, 100), state: cut(r.status === 'completed' ? r.conclusion : r.status, 30), at: cut(r.updated_at, 30), url: link(r.html_url) })),
      ...(alerts ? { alerts: alerts.map((a) => ({ severity: cut(a.security_advisory?.severity, 20), title: `${cut(a.dependency?.package?.name, 100)}: ${cut(a.security_advisory?.summary)}`, url: link(a.html_url) })).sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity)) }
        : { noAlerts: !inside ? 'Security alerts are shown to people who may change this repository, as on GitHub.' : 'GitHub does not show this server the alerts. Turn on Dependabot alerts in the repository\'s settings, and let the server\'s GitHub account read them.' }),
      rules: [{ name: 'A README says what it is', ok: has(/^readme/) }, { name: 'A license says how it may be used', ok: has(/^(license|licence|copying)/) }, { name: 'A .gitignore keeps local files out', ok: has(/^\.gitignore$/) }, { name: 'A workflow checks each change', ok: last.size > 0 }],
    };
  }

  /** Each environment GitHub knows, with what was last deployed there and how it ended. */
  async deployments(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name);
    const [envs, all] = await Promise.all([this.read<Row>(`repos/${repo}/environments`), this.read<Row[]>(`repos/${repo}/deployments?per_page=50`)]);
    const known = (envs.environments ?? []) as Row[];
    const names = [...new Set([...known.map((e) => cut(e.name, 100)), ...all.map((d) => cut(d.environment, 100))])].slice(0, 10);
    return { environments: await Promise.all(names.map(async (n) => {
      const approval = ((known.find((e) => e.name === n)?.protection_rules ?? []) as Row[]).some((r) => r.type === 'required_reviewers');
      // GitHub lists the newest first.
      const d = all.find((x) => x.environment === n);
      if (!d) return { name: n, approval };
      const s = (await this.read<Row[]>(`repos/${repo}/deployments/${Number(d.id)}/statuses?per_page=1`))[0];
      const url = typeof s?.environment_url === 'string' && /^https?:\/\//.test(s.environment_url) ? cut(s.environment_url) : undefined;
      return { name: n, approval, last: { ref: cut(d.ref, 100), state: cut(s?.state ?? 'pending', 30), at: cut(d.created_at, 30), by: cut(d.creator?.login, 60), ...(url ? { url } : {}) } };
    })) };
  }

  /** Each open pull request with how its QA went, in one question. The result is the commit status that every QA run writes. */
  async qa(p: Resolved, name: unknown): Promise<object> {
    const repo = this.allowed(p, name), [owner, short] = repo.split('/'), key = `repos/${repo}/#qa`, have = this.kept.get(key);
    const asked = have && this.now() - have.at < KEEP_MS ? have.value as Promise<Row> : this.gh('POST', 'graphql', {
      query: 'query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url isDraft updatedAt isCrossRepository author{login} commits(last:1){nodes{commit{status{contexts{context state description createdAt targetUrl}}}}}}}}}', variables: { o: owner, n: short },
    }) as Promise<Row>;
    if (asked !== have?.value) { this.kept.set(key, { at: this.now(), value: asked }); asked.catch(() => this.kept.delete(key)); }
    const [r, flows] = await Promise.all([asked, this.read<Row>(`repos/${repo}/actions/workflows?per_page=100`)]);
    return {
      on: ((flows.workflows ?? []) as Row[]).some((x) => x.path === QA_WORKFLOW && x.state === 'active'),
      secrets: `https://github.com/${repo}/settings/secrets/actions`,
      pulls: ((r.data?.repository?.pullRequests?.nodes ?? []) as Row[]).map((x) => {
        const s = ((x.commits?.nodes?.[0]?.commit?.status?.contexts ?? []) as Row[]).find((c) => c.context === CONTEXT);
        return { number: Number(x.number), title: cut(x.title), by: cut(x.author?.login, 60), draft: x.isDraft === true, fork: x.isCrossRepository === true, at: cut(x.updatedAt, 30), url: link(x.url),
          ...(s ? { state: cut(s.state, 20).toLowerCase(), said: cut(s.description), tested: cut(s.createdAt, 30), ...(s.targetUrl ? { run: link(s.targetUrl) } : {}) } : {}) };
      }),
    };
  }

  /** What the test of one pull request would have filed, for a person to send. */
  async noted(p: Resolved, name: unknown, pull: unknown): Promise<object> {
    const repo = this.allowed(p, name), n = this.number(pull);
    const all = await this.read<Row[]>(`repos/${repo}/issues/${n}/comments?per_page=100`);
    const last = all.filter(byTheTeam).map((c) => String(c.body ?? '')).filter((b) => b.startsWith(`<!-- onecrew-qa pull=${n} sha=`)).at(-1);
    return { found: last ? readNoted(last) : [] };
  }

  /** Tests one pull request now, on GitHub Actions. */
  async testPull(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true), n = this.number(b.pull), about = await this.read<Row>(`repos/${repo}`);
    await this.gh('POST', `repos/${repo}/actions/workflows/${QA_WORKFLOW.split('/').at(-1)}/dispatches`, { ref: this.ref(about.default_branch), inputs: { pull: String(n) } });
    this.changed(repo);
    return `#${n} is being tested on GitHub Actions. The result is written on the pull request.`;
  }

  /** Opens a pull request that turns the tests on. Nothing changes until people there merge it. */
  async setUpQa(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true), about = await this.read<Row>(`repos/${repo}`), base = this.ref(about.default_branch);
    let raw: Record<string, unknown> | undefined;
    try { raw = JSON.parse(Buffer.from(String(((await this.gh('GET', `repos/${repo}/contents/.onecrew/qa.json?ref=${encodeURIComponent(base)}`)) as Row).content ?? ''), 'base64').toString('utf8')) as Record<string, unknown>; } catch (e) { if (!/404|Not Found/i.test((e as Error).message)) throw e; }
    const words = (v: unknown): string => String(v ?? '').trim(), files: { path: string; content: string }[] = [];
    if (!raw) {
      if (!words(b.start) || !words(b.url)) throw new Error('Say how the app is started and the address it then answers at.');
      raw = { version: 1, projects: { [repo.split('/')[1]!.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app']: { url: words(b.url), pulls: { ...(words(b.install) ? { install: words(b.install) } : {}), start: words(b.start) } } } };
      files.push({ path: '.onecrew/qa.json', content: `${JSON.stringify(raw, null, 2)}\n` });
    }
    const settings = parseQaSettings(raw);
    files.push({ path: QA_WORKFLOW, content: qaWorkflow(settings, VERSION) });
    const head = (await this.gh('GET', `repos/${repo}/git/ref/heads/${base}`)) as Row, sha = String(head.object?.sha ?? '');
    const tree = (await this.gh('POST', `repos/${repo}/git/trees`, { base_tree: sha, tree: files.map((f) => ({ ...f, mode: '100644', type: 'blob' })) })) as Row;
    const commit = (await this.gh('POST', `repos/${repo}/git/commits`, { message: 'ci: test every pull request with OneCrew QA', tree: tree.sha, parents: [sha] })) as Row;
    const branch = `onecrew/qa-${String(commit.sha).slice(0, 7)}`, secrets = [...variables(settings), 'ANTHROPIC_API_KEY'];
    await this.gh('POST', `repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
    const pr = (await this.gh('POST', `repos/${repo}/pulls`, { title: 'Test every pull request with OneCrew QA', head: branch, base, body: `Every pull request is then tested on the running app, and the result is written on it.\n\nBefore merging, add these repository secrets: ${secrets.map((s) => `\`${s}\``).join(', ')}.\n\nOpened by @${p.employee.login} from the company server.` })) as Row;
    this.changed(repo);
    return `Pull request #${pr.number} turns it on when it is merged. Add these secrets to the repository first: ${secrets.join(', ')}.`;
  }

  private async kind(repo: string, kind: IssueType): Promise<{ type?: string; labels?: string[] }> {
    const names = (v: unknown): string[] => (Array.isArray(v) ? v.map((x: Row) => cut(x?.name, 100)) : []);
    // A personal account has no issue types, and GitHub answers with a refusal.
    const [types, labels] = await Promise.all([this.read(`orgs/${repo.split('/')[0]}/issue-types`).then(names, () => []), this.read(`repos/${repo}/labels?per_page=100`).then(names)]);
    const k = chooseKind(kind, types, labels);
    return { ...(k.type ? { type: k.type } : {}), ...(k.label ? { labels: [k.label] } : {}) };
  }

  async openIssue(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true), title = String(b.title ?? '').trim();
    if (!title) throw new Error('a title is required');
    const kind = (ISSUE_TYPES as readonly unknown[]).includes(b.type) ? await this.kind(repo, b.type as IssueType) : {};
    const r = (await this.gh('POST', `repos/${repo}/issues`, { ...kind, title: title.slice(0, 250), body: `${String(b.body ?? '').trim()}\n\nOpened by @${p.employee.login} from the company server.`.trim() })) as Row;
    this.changed(repo);
    return `Issue #${r.number} is open in ${repo}.`;
  }

  /** Publishing a release tags the branch, and may start the repository's own release workflow. */
  async release(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true), tag = String(b.tag ?? '').trim(), branch = this.ref(b.branch);
    if (!/^[A-Za-z0-9][\w.+-]{0,99}$/.test(tag)) throw new Error('a version such as v1.2.0 is required');
    const all = (await this.gh('GET', `repos/${repo}/releases?per_page=100`)) as Row[];
    if (all.some((x) => x.tag_name === tag)) throw new Error(`${repo} already has a release ${tag}`);
    const notes = [String(b.notes ?? '').trim(), `Published by @${p.employee.login} from the company server.`].filter(Boolean).join('\n\n');
    await this.gh('POST', `repos/${repo}/releases`, { tag_name: tag, target_commitish: branch, name: tag, generate_release_notes: true, prerelease: b.prerelease === true, body: notes });
    this.changed(repo);
    return `${tag} of ${repo} is published${b.prerelease === true ? ' as a pre-release' : ''}.`;
  }

  async start(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true), id = this.number(b.workflow), branch = this.ref(b.branch);
    try { await this.gh('POST', `repos/${repo}/actions/workflows/${id}/dispatches`, { ref: branch }); } catch (e) {
      throw /workflow_dispatch/.test((e as Error).message) ? new Error('That workflow cannot be started by hand: its file needs the workflow_dispatch trigger.') : e;
    }
    this.changed(repo);
    return `It is started on ${branch}. GitHub lists it in a few seconds.`;
  }

  async again(p: Resolved, b: Record<string, unknown>): Promise<string> {
    const repo = this.allowed(p, b.repo, true);
    await this.gh('POST', `repos/${repo}/actions/runs/${this.number(b.run)}/rerun-failed-jobs`);
    this.changed(repo);
    return 'The failed jobs are running again.';
  }

  private ref(v: unknown): string {
    const s = String(v ?? '').trim();
    if (!/^\w[\w./-]{0,199}$/.test(s) || s.includes('..')) throw new Error('a branch name is required');
    return s;
  }
  private number(v: unknown): number {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('choose one from the list');
    return n;
  }
}
