/**
 * The Access and Documents pages of a company server: who may open what and why, the company's documents, the Drive's
 * structure, staff records and their backups, and people who leave. Everything is checked for the person signed in; the
 * company owner decides, someone who manages a part decides on that part, an auditor reads.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { backupBytes, backupState, makeBackup, startBackups, testBackup } from '../core/company/backup.ts';
import { find, isCurrent, list } from '../core/company/decisions.ts';
import { departments } from '../core/company/departments.ts';
import { accessOf } from '../core/company/access-of.ts';
import { accessDesk, type AccessDesk, type Said } from '../core/company/access-desk.ts';
import { cleanPath, endAccess, endAllFor, giveAccess, holds, keepApart, mayDoc, readDocAccess, toWords } from '../core/company/doc-access.ts';
import { documentFile, documentsFor, moveDocuments, openDocument, planMove, saveDocument } from '../core/company/documents.ts';
import { useStaffHome } from '../core/company/home.ts';
import { startOffboarding } from '../core/company/offboard.ts';
import { employees, PROFILES, resolve, snapshot, type Resolved } from '../core/company/people.ts';
import { readAccess } from '../core/company/repo-access.ts';
import { moveStaff, noteStaff, staffChanges, staffState } from '../core/company/staff-store.ts';
import type { DriveApi } from '../core/drive/api.ts';
import { connect } from '../core/drive/cli.ts';
import { companyLayout } from '../core/drive/grants.ts';
import { readConfig, writeConfig } from '../core/drive/layout.ts';
import { applyDrive, planDrive, undoDrive, type PlanInput, type Undo } from '../core/drive/structure.ts';
import { runCrew, type RunCrew } from '../core/host/assistants.ts';
import { driveState } from '../core/host/drive-key.ts';
import { readApp } from '../core/host/github-app.ts';
import type { Gh } from '../core/host/github-work.ts';
import { appendAudit, auditFile } from '../core/hub/audit.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { addReport } from '../core/results/server.ts';
import { readRecord, writeJsonAtomic } from '../core/state.ts';
import type { WebAction } from './server.ts';

const DAY = 86_400_000;
interface Check { at: number; found: string[]; problems: string[] }
interface Job { state: 'working' | 'done'; what: string; said?: string; failed?: string[] }
const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`); return v.trim(); };

export interface AccessApi {
  forPerson: (p: Resolved) => { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> };
  /** What is done once a day: a backup, and a look at who can open what outside OneCrew. */
  daily: () => Promise<void>;
  /** A repository change made elsewhere on the server, put into what the pages show. */
  noted: AccessDesk['noted'];
  follow: AccessDesk['follow'];
}

export function accessApi(o: { root: string; home: string; now: () => number; gh: Gh; save: (p: Resolved, message: string) => string[]; jobs: (id: string) => boolean; stopJobs: (id: string, by: string) => void; run?: RunCrew; drive?: () => DriveApi }): AccessApi {
  const { root, home, now } = o, checkFile = join(home, 'host', 'access-check.json'), undoFile = join(home, 'host', 'drive-undo.json');
  useStaffHome(root, home);
  const desk = accessDesk({
    root, home, now, gh: o.gh, app: () => readApp(home),
    drive: () => { if (!connected()) return undefined; const account = driveState(root, home).account; return { api: o.drive ? o.drive() : connect(root, readConfig(root)), ...(account ? { account } : {}) }; },
    tell: (who, title, lines) => { addReport(home, who, { from: 'access', title, lines, at: now() }); },
  });
  let job: Job | undefined, checking: Promise<Check> | undefined;

  const drive = (places?: Record<string, string>, closeTop = false): PlanInput => {
    const account = driveState(root, home).account, config = readConfig(root), people = employees(root);
    if (!account && !o.drive) throw new Error('Google Drive is not connected. An owner or administrator connects it on the Connections page');
    return { api: o.drive ? o.drive() : connect(root, config), layout: companyLayout(root, config, now()), config, people, now: now(), ...(account ? { account } : {}), ...(places ? { places } : {}), closeTop };
  };
  const connected = (): boolean => o.drive !== undefined || driveState(root, home).account !== undefined;

  /** What outside OneCrew does not agree with what the company decided here. It changes nothing. */
  async function look(): Promise<Check> {
    const found: string[] = [], problems: string[] = [], repo = originRepo(root);
    if (repo) try { for (const f of (await readAccess(root, repo, repo, o.gh)).findings) found.push(`GitHub: ${f.text}`); } catch (e) { problems.push(`GitHub was not checked: ${(e as Error).message.slice(0, 200)}`); }
    if (connected()) try {
      const plan = await planDrive(drive()), off = plan.steps.filter((s) => s.do === 'end' || s.do === 'share');
      // A Drive nobody has put in order yet differs everywhere; that is one thing to do, not a hundred changes.
      if (plan.steps.some((s) => s.do === 'make' || s.do === 'move')) found.push('Google Drive: the folders are not in the structure yet. Look at the plan under Drive');
      else for (const s of off.slice(0, 20)) found.push(`Google Drive, to put right: ${s.words}`);
      if (plan.wide.length) found.push(`Google Drive: the company folder itself is shared with ${plan.wide.join(', ')}, which reaches Restricted too`);
    } catch (e) { problems.push(`Google Drive was not checked: ${(e as Error).message.slice(0, 200)}`); }
    try { await desk.refresh(); } catch (e) { problems.push(`The organization's repositories were not checked: ${(e as Error).message.slice(0, 200)}`); }
    for (const x of desk.advice().filter((s) => s.kind === 'close' && !found.includes(`GitHub: ${s.text}`)).slice(0, 20)) found.push(`${x.where}: ${x.text}. ${x.why}`);
    const staff = staffState(root);
    if (staff.apart && staff.files.length) found.push(`The company repository holds staff records again (${staff.files.join(', ')}). They decide nothing; press Take them out under Staff records`);
    for (const r of readDocAccess(root).rules) if (r.to.startsWith('person:') && !resolve(root, r.to.slice(7))) found.push(`Documents: a rule names ${r.to.slice(7)}, who is not active`);
    const before = readRecord<Check>(checkFile, { at: 0, found: [], problems: [] }), c = { at: now(), found, problems };
    writeJsonAtomic(checkFile, c);
    const fresh = found.filter((f) => !before.found.includes(f));
    if (fresh.length) for (const e of employees(root)) if (e.status === 'active' && e.authority === 'company_owner') addReport(home, e.id, { from: 'access', title: 'Who can open what has changed', lines: [...fresh, 'Open Access to see it all and put it right.'], at: now() });
    return c;
  }
  const check = (): Promise<Check> => (checking ??= look().finally(() => { checking = undefined; }));

  const person = (id: string) => { const x = accessOf(root, id, { drive: connected(), now: now() }), active = x.status === 'active'; return { ...x, jobs: active && o.jobs(x.id), runs: active && ['company_owner', 'system_administrator'].includes(x.authority) }; };
  const leaving = (): { id: string; status: string; decision?: string; ready: boolean }[] => employees(root).filter((e) => e.status === 'offboarding').map((e) => {
    const d = list(root).filter((x) => x.action === 'offboarding' && x.sources.includes(`employee:${e.id}`) && ['proposed', 'approved'].includes(x.status)).at(-1);
    return { id: e.id, status: e.status, ...(d ? { decision: d.id } : {}), ready: d !== undefined && isCurrent(root, find(root, d.id)!) };
  });

  function forPerson(p: Resolved): ReturnType<AccessApi['forPerson']> {
    const me = p.employee.id, owner = p.authority === 'company_owner', sees = owner || p.authority === 'system_administrator' || p.authority === 'auditor';
    const audit = (what: string, detail: string): void => { appendAudit(auditFile(home), { who: me, what, scope: 'company', outcome: 'ok', from: 'web', detail }, now()); };
    const kept = (what: string, said: string): { said: string; lines?: string[] } => {
      const words = `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
      noteStaff(root, me, words, now());
      const problem = o.save(p, words);
      audit(what, words);
      return { said: words, ...(problem.length ? { lines: problem } : {}) };
    };
    const told = (what: string, r: Said): { said: string; lines?: string[] } => { const k = kept(what, r.said), lines = [...(r.lines ?? []), ...(k.lines ?? [])]; return { said: k.said, ...(lines.length ? { lines } : {}) }; };
    const endpoints: Record<string, (q: URLSearchParams) => unknown> = {
      documents: () => ({ documents: documentsFor(root, p, now()), changes: p.authority !== 'auditor' }),
      document: (q) => openDocument(root, p, text(q.get('path'), 'the document')),
      'document-file': (q) => { const f = documentFile(root, p, text(q.get('path'), 'the document')); audit('document download', f.path); return { name: f.path.split('/').at(-1), data: f.bytes.toString('base64') }; },
      'document-move': (q) => planMove(root, p, { from: text(q.get('from'), 'the folder'), to: text(q.get('to'), 'the new place') }),
      access: () => {
        const a = readDocAccess(root), decides = (path: string): boolean => p.authority !== 'auditor' && mayDoc(a, p, path, 'manage', now()), people = employees(root).filter((e) => e.status === 'active');
        const rules = a.rules.filter((r) => sees || decides(r.path)).map((r) => ({ ...r, words: toWords(r.to), over: !holds(r, now()), mayEnd: decides(r.path) })), some = owner || rules.some((r) => r.mayEnd);
        const folders = !some ? [] : [...new Set(documentsFor(root, p, now()).flatMap((d) => { const s = d.path.split('/'); return s.map((_, i) => s.slice(0, i + 1).join('/')); }))].filter(decides).sort();
        return {
          me, owner, sees, mine: person(me), rules, apart: a.apart.filter((x) => sees || decides(x)), decides: some, folders: owner ? ['', ...folders] : folders,
          to: some ? [{ value: 'everyone', label: 'Everyone' }, ...PROFILES.filter((r) => r !== 'company_owner').map((r) => ({ value: `role:${r}`, label: `Every ${r.replaceAll('_', ' ')}` })), ...departments(root).map((d) => ({ value: `department:${d.id}`, label: `Everyone in ${d.name}` })), ...(snapshot(root)?.teams ?? []).map((t) => ({ value: `team:${t.slug}`, label: `GitHub team ${t.slug}` })), ...people.map((e) => ({ value: `person:${e.id}`, label: e.id }))] : [],
          ...(sees ? { people: employees(root).filter((e) => e.status !== 'offboarded').map((e) => e.id), leaving: leaving(), check: readRecord<Check | null>(checkFile, null), staff: staffState(root), history: staffChanges(root), backups: backupState(home, now()), repo: originRepo(root) ?? null, drive: connected() } : {}),
        };
      },
      'access-mine': () => desk.mine(p),
      ...(sees ? { 'access-more': () => ({ ...desk.view(), decides: owner }), 'access-person': (q: URLSearchParams) => person(text(q.get('id'), 'a person')) } : {}),
      ...(owner ? {
        'access-drive': async (q: URLSearchParams) => {
          if (job?.state === 'working') return { job };
          const undo = existsSync(undoFile) && readRecord<Undo[]>(undoFile, []).length > 0;
          if (!connected()) return { connected: false };
          const places = JSON.parse(q.get('places') || '{}') as Record<string, string>;
          return { connected: true, plan: await planDrive(drive(places, q.get('close') !== '0')), undo, ...(job ? { job } : {}) };
        },
        'access-backup': (q: URLSearchParams) => { const file = text(q.get('file'), 'the backup'), b = backupBytes(home, file); audit('backup download', file); return { name: file, data: b.toString('base64') }; },
      } : {}),
    };
    const actions: Record<string, WebAction> = {
      'access-ask': { confirm: true, run: (b) => kept('access request', desk.ask(p, { kind: text(b.kind, 'what it is'), on: text(b.on, 'what you need'), level: text(b.level, 'what you need to do'), until: b.until, why: text(b.why, 'why you need it') }).said) },
      'access-withdraw': { run: (b) => kept('access request', desk.withdraw(p, text(b.id, 'a request')).said) },
      'drive-address': { confirm: true, run: async (b) => told('Google account', await desk.address(p, typeof b.person === 'string' && b.person ? b.person : me, text(b.email, 'the address'))) },
      ...(sees ? { 'access-read': { run: async () => { const r = await desk.refresh(); return { said: `${r.repos.length} repositories read.`, ...(r.problems.length ? { lines: r.problems } : {}) }; } } } : {}),
    };
    if (p.authority !== 'auditor') Object.assign(actions, {
      'document-save': { run: (b) => kept('document', saveDocument(root, p, { path: text(b.path, 'the document'), text: typeof b.text === 'string' ? b.text : '', ...(typeof b.hash === 'string' ? { hash: b.hash } : {}) })) },
      'document-move': { confirm: true, run: (b) => kept('documents moved', moveDocuments(root, p, { from: text(b.from, 'the folder'), to: text(b.to, 'the new place'), hash: text(b.hash, 'the plan you looked at') })) },
      'access-give': { confirm: true, run: (b) => kept('document access', giveAccess(root, p, { path: String(b.path ?? ''), to: text(b.to, 'who'), level: text(b.level, 'what they may do'), ...(typeof b.until === 'string' && b.until ? { until: b.until } : {}) }, now())) },
      'access-end': { confirm: true, run: (b) => kept('document access', endAccess(root, p, text(b.id, 'a rule'), now())) },
      'access-apart': { confirm: true, run: (b) => kept('document access', keepApart(root, p, cleanPath(text(b.path, 'a folder')), b.on === true || b.on === 'true', now())) },
    } satisfies Record<string, WebAction>);
    if (owner) Object.assign(actions, {
      'access-accept': { confirm: true, run: async (b) => told('access suggestions', await desk.accept(p, Array.isArray(b.ids) ? b.ids.map(String) : [text(b.ids, 'a suggestion')])) },
      'access-hide': { run: (b) => kept('access suggestions', desk.hide(p, text(b.id, 'a suggestion')).said) },
      'access-answer': { confirm: true, run: async (b) => told('access request', await desk.answer(p, text(b.id, 'a request'), b.yes === true || b.yes === 'true', { ...(typeof b.level === 'string' ? { level: b.level } : {}), until: b.until, ...(typeof b.said === 'string' ? { said: b.said } : {}) })) },
      'drive-give': { confirm: true, run: async (b) => told('Drive access', await desk.driveGive(p, { on: text(b.address || b.on, 'a folder or file'), to: text(b.to, 'who'), level: text(b.level, 'what they may do'), until: b.until })) },
      'drive-end': { confirm: true, run: async (b) => told('Drive access', await desk.driveEnd(p, text(b.id, 'what to end'))) },
      'repo-give': { confirm: true, run: async (b) => told('repository access', await desk.repoGive(p, { repo: text(b.repo, 'the repository'), person: text(b.person, 'who'), level: text(b.level, 'what they may do'), until: b.until })) },
      'access-check': { run: async () => { const c = await check(); return { said: c.found.length ? `${c.found.length} thing${c.found.length === 1 ? '' : 's'} to look at.` : c.problems.length ? 'Not everything could be checked.' : 'Nothing outside OneCrew differs from what you decided.', ...(c.problems.length ? { lines: c.problems } : {}) }; } },
      'drive-apply': { confirm: true, run: async (b) => {
        if (job?.state === 'working') throw new Error('the Drive is being put in order right now');
        const places = (typeof b.places === 'object' && b.places !== null ? b.places : JSON.parse(String(b.places || '{}'))) as Record<string, string>, i = drive(places, b.close !== false && b.close !== 'false'), hash = text(b.hash, 'the plan you looked at');
        // Looked at again before anything is said to begin, so an out-of-date plan is refused at once.
        if ((await planDrive(i)).hash !== hash) throw new Error('the Drive or your people changed since you looked. Look at the plan again');
        job = { state: 'working', what: 'Putting the Drive in order' };
        audit('drive structure', `approved ${hash.slice(0, 12)}`);
        void applyDrive(i, hash, (c) => writeConfig(root, c)).then((r) => {
          if (r.undo.length) writeJsonAtomic(undoFile, [...r.undo, ...readRecord<Undo[]>(undoFile, [])]);
          kept('drive structure', `the company Drive is put in order: ${r.done} steps${r.failed.length ? `, ${r.failed.length} did not work` : ''}`);
          job = { state: 'done', what: 'Putting the Drive in order', said: `${r.done} step${r.done === 1 ? '' : 's'} done.`, failed: r.failed };
        }).catch((e: Error) => { job = { state: 'done', what: 'Putting the Drive in order', said: 'It stopped.', failed: [e.message] }; });
        return { said: 'The Drive is being put in order. It takes a few minutes, and this page shows when it is done.' };
      } },
      'drive-undo': { confirm: true, run: async () => {
        if (job?.state === 'working') throw new Error('the Drive is being put in order right now');
        const r = await undoDrive(drive().api, readRecord<Undo[]>(undoFile, []));
        if (!r.failed.length) writeJsonAtomic(undoFile, []);
        job = undefined;
        return { ...kept('drive structure', `${r.done} folder names and places are as they were. Who may open them stays as it is now`), ...(r.failed.length ? { lines: r.failed } : {}) };
      } },
      'staff-move': { confirm: true, run: () => { const n = moveStaff(root, me, now()); return kept('staff records', `staff records are kept by this server and are out of the company repository (${n.join(', ')})`); } },
      'backup-start': { confirm: true, run: () => {
        const key = startBackups(home, now());
        audit('backups', 'a new recovery key');
        let first = 'The first backup is made.';
        try { makeBackup(root, home, now()); } catch (e) { first = (e as Error).message; }
        return { said: 'Backups are on. Keep this recovery key now: it is not shown again', lines: [key, '', 'Put it in your password manager, away from this server. Without it no backup can be opened, by you or by anyone.', first] };
      } },
      'backup-now': { run: () => { const r = makeBackup(root, home, now()); audit('backups', r.file); return { said: `Backed up: ${r.files.length} files.` }; } },
      'backup-test': { run: (b) => { const said = testBackup(home, text(b.key, 'the recovery key'), now()); audit('backups', 'tested'); return { said }; } },
      'offboard-start': { confirm: true, run: (b) => { const id = text(b.id, 'a person'), to = typeof b.transferTo === 'string' && b.transferTo ? b.transferTo : undefined, r = startOffboarding(root, id, { id: me, kind: 'human' }, to); return kept('offboarding', `${id} is leaving. What they can open ends when ${r.decisionId} is approved on the Decisions page and you press Finish here`); } },
      'offboard-finish': { confirm: true, run: async (b) => {
        const id = text(b.id, 'a person'), d = leaving().find((x) => x.id === id);
        if (!d?.ready || !d.decision) throw new Error(`the decision for ${id} is not approved yet: open it on the Decisions page`);
        const r = await (o.run ?? runCrew)(['company', 'people', 'offboard', id, '--decision', d.decision], { root, home });
        const gone = employees(root).find((e) => e.id === id)?.status === 'offboarded';
        if (gone) { endAllFor(root, id); if (o.jobs(id)) o.stopJobs(id, me); }
        kept('offboarding', gone ? `${id} has left` : `${id} still has access somewhere`);
        return { said: gone ? `${id} has left, and nothing in their name remains.` : `${id} still has access somewhere`, lines: r.out.split('\n') };
      } },
    } satisfies Record<string, WebAction>);
    return { endpoints, actions };
  }

  return {
    forPerson,
    noted: (repo, c) => desk.noted(repo, c),
    follow: (run) => desk.follow(run),
    daily: async () => {
      const ended = await desk.expire();
      if (ended.length) { appendAudit(auditFile(home), { who: 'server', what: 'access that ended', scope: 'company', outcome: 'ok', from: 'web', detail: ended.join('; ').slice(0, 1000) }, now()); for (const e of employees(root)) if (e.status === 'active' && e.authority === 'company_owner') addReport(home, e.id, { from: 'access', title: 'Access reached its last day', lines: ended, at: now() }); }
      noteStaff(root, 'server', 'Changed on the server', now());
      // Said on the page; the next time tries again.
      if (backupState(home, now()).due) try { makeBackup(root, home, now()); } catch { /* kept as the problem the page shows */ }
      if (now() - readRecord<Check>(checkFile, { at: 0, found: [], problems: [] }).at >= DAY) await check();
    },
  };
}
