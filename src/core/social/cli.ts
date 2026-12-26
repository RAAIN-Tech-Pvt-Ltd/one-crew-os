/** `onecrew social`: post plans and the posts made from them. */
import { proveActor } from '../company/signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { accessToken, appFor, appHelp, beginConnect, disconnect, finishConnect, setApp } from './accounts.ts';
import { approvePost, askForChange, editPost, preview, rejectPost, type AnswerInput } from './approval.ts';
import { planFrom, upcoming } from './plans.ts';
import { openAddress, waitForReturn } from './loopback.ts';
import { lookPost, removePost, retryPost } from './publisher.ts';
import { SECRET_ENV } from '../delivery/services.ts';
import { countsText } from './report.ts';
import { SocialStore } from './store.ts';
import { syncJob, tick, tickedText, writePost, type Deps } from './tick.ts';
import { parseFlags, type Flags } from '../flags.ts';
import { dataHome } from '../paths.ts';
import { secretStore } from '../storage/vault.ts';
import { latest, PLATFORMS, type Account, type MediaWanted, type Plan, type Post, type Source } from './types.ts';

export const SOCIAL_HELP = `onecrew social plan add "<what the posts are about>" --to <account>[,...] --at "<when>"   plan one post or a series
      --at           once 2027-01-10 09:00, daily 09:00, weekdays 09:00, weekly mon 09:00 or monthly 1 09:00, in this computer's time
      --to           ${PLATFORMS.join(', ')}, each as <platform>:<name>, such as linkedin:mycompany
      --search <q>   facts from the company's own documents (the topic when no source is named)
      --doc <file>   a document of this repository; --releases the newest changelog section; --work [label] finished work items
      --tone <t>     how it should sound; --lead <24h> how long before its slot it is drafted; --late next|skip when nobody approved in time
      --asset <file> an image or video; --brand a brand kit picture; --clip <video>@<start>+<seconds>; --generate allow made pictures
      --by <id>      the employee who owns the plan; --scope department:<name> lets that department's lead approve
onecrew social plan list | show <SP-n> | pause <SP-n> | resume <SP-n> | remove <SP-n>
onecrew social list [--all]    the posts: what is being written, waits for approval, is approved or was published
onecrew social show <P-n>      one post, whole
onecrew social write <P-n> ["<what to change>"]   write it now, or again
onecrew social edit <P-n> --account <account> [--text "<words>"] [--title "<words>"] [--by <id>]   your own wording; it needs an approval again
onecrew social approve <P-n> [--by <your id>]   prints the whole post; --version <n> --yes approves exactly that version
onecrew social change <P-n> "<what to change>" | reject <P-n> "<why>" [--by <your id>]
onecrew social accounts        the connected accounts, and until when each sign-in lasts
onecrew social accounts connect <account> [--page <id>] [--by <your id>]   sign in with the company's own app, in your browser
      --paste        when the browser is on another computer: then onecrew social accounts finish "<the address it ended on>"
onecrew social accounts check <account>   whether it still works; it is renewed when it is about to end
onecrew social accounts disconnect <account> [--by <your id>]
onecrew social app             the company's own app on each platform: where to register it, and its return address
onecrew social app set <platform> <client id> [--by <your id>]   keep it; its secret is read from the terminal or a pipe
onecrew social secret set <NAME> | remove <NAME>   keep an app's secret in this computer's secret store; it is read from the terminal or a pipe
onecrew social retry <P-n>     send a post again to the accounts it did not reach
onecrew social look <P-n>      whether a published post is still there on each platform
onecrew social remove <P-n> [--account <account>] [--by <your id>]   take a published post down
onecrew social pause | resume  stop every scheduled publish at once, and start again
onecrew social tick            what the schedule runs every 15 minutes while there is a plan`;

export interface SocialIO extends Pick<Deps, 'writer' | 'probe' | 'media' | 'fetch' | 'hub' | 'env' | 'secrets' | 'sleep'> { /** Opens an address in the browser. */ open?: (url: string) => void; /** Reads one line a person types, without showing it. */ secretLine?: () => Promise<string>; out: (t: string) => void; now?: () => number; home?: string; api?: GitHubApi }

const BARE = ['yes', 'releases', 'brand', 'generate', 'all', 'json', 'paste'];
/** `--work` alone means every finished item, so its label is optional. */
const flagsOf = (args: string[]): Flags => parseFlags(args, BARE, ['work']);

/** Who `--by` names, proven where the company asks people to sign in. */
const person = (root: string, f: Flags, io: SocialIO): string | undefined => proveActor(root, f.one('by'), io.api ?? ghApi);

/** `90m`, `24h` or `3d`, in minutes. */
function minutes(text: string): number {
  const m = /^(\d+)(m|h|d)$/.exec(text);
  if (!m) throw new Error(`'${text}': write a time as 90m, 24h or 3d`);
  return Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2] as 'm' | 'h' | 'd'];
}
function clip(text: string): NonNullable<MediaWanted['clips']>[number] {
  const m = /^(.+)@(\d+(?:\.\d+)?)\+(\d+(?:\.\d+)?)$/.exec(text);
  if (!m || Number(m[3]) <= 0) throw new Error(`'${text}': write a clip as <video>@<start>+<seconds>, such as demo.mp4@12+20`);
  return { file: m[1]!, start: Number(m[2]), seconds: Number(m[3]) };
}

export const when = (t: number): string => { const d = new Date(t); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const describeSource = (s: Source): string => (s.kind === 'search' ? `documents about "${s.query}"` : s.kind === 'document' ? s.path : s.kind === 'releases' ? 'the newest release notes' : `finished work${s.label ? ` labelled ${s.label}` : ''}`);
const planLine = (p: Plan, next: number | undefined): string => `${p.id}  ${p.topic}\n  ${p.accounts.join(', ')}  ${p.at}  ${p.paused ? 'paused' : next === undefined ? 'no slot left' : `next ${when(next)}`}`;

function planLines(p: Plan, next: number | undefined): string[] {
  return [
    planLine(p, next),
    `  from ${p.sources.map(describeSource).join('; ')}`,
    `  drafted ${p.leadMinutes % 60 ? `${p.leadMinutes} minutes` : `${p.leadMinutes / 60} hours`} before its slot; not approved in time: ${p.late === 'next' ? 'moves to the next slot' : 'skipped'}`,
    ...(p.tone ? [`  sounds ${p.tone}`] : []), ...(p.owner ? [`  owned by ${p.owner}`] : []), ...(p.scope ? [`  for ${p.scope}`] : []),
  ];
}

export function postLines(p: Post): string[] {
  const v = latest(p);
  return [
    `${p.id}  ${p.topic}`,
    `  ${p.state}, for ${when(p.slot)}, from ${p.plan}`,
    ...(p.problems ?? []).map((x) => `  ! ${x}`),
    ...(v ? v.variants.flatMap((x) => ['', `${x.account}${x.title ? `: ${x.title}` : ''}`, ...x.text.split('\n').map((l) => `  ${l}`), ...x.media.map((m) => `  [${m.type}${m.origin === 'generated' ? ', generated' : ''}] ${m.alt}`)]) : []),
    ...(v?.used.length ? ['', 'Written from', ...v.used.map((u) => `  ${u.ref}  ${u.title}`)] : []),
    ...(p.results.length ? ['', ...p.results.map((r) => `${r.account}: ${r.state}${r.url ? ` ${r.url}` : ''}${r.visibility ? `, seen by ${r.visibility}` : ''}${r.reason ? ` (${r.reason})` : ''}${r.metrics && countsText(r.metrics) ? `: ${countsText(r.metrics)}` : ''}${r.metrics?.missing ? `, no counts: ${r.metrics.missing}` : ''}`)] : []),
    '', ...p.history.map((h) => `${when(h.at)}  ${h.what}`),
  ];
}

export async function socialCommand(args: string[], root: string, io: SocialIO): Promise<number> {
  const now = io.now ?? Date.now;
  const out = io.out;
  let store: SocialStore | undefined;
  try {
    const f = flagsOf(args);
    const [sub = 'help', ...rest] = f.pos;
    const json = f.has('json');
    if (sub === 'help') { out(SOCIAL_HELP); return args.length ? 0 : 2; }
    store = new SocialStore(root, io.home);
    const deps = (): Deps => ({ root, store: store!, now, ...((io.env ?? process.env).ONECREW_SERVER ? { origin: (io.env ?? process.env).ONECREW_SERVER! } : {}), ...(io.home ? { home: io.home } : {}), ...(io.writer ? { writer: io.writer } : {}), ...(io.probe ? { probe: io.probe } : {}), ...(io.media ? { media: io.media } : {}), ...(io.fetch ? { fetch: io.fetch } : {}), ...(io.hub ? { hub: io.hub } : {}), ...(io.env ? { env: io.env } : {}), ...(io.secrets ? { secrets: io.secrets } : {}), ...(io.sleep ? { sleep: io.sleep } : {}) });
    if (sub === 'write') {
      const p = store.post(rest[0] ?? '');
      if (!['drafting', 'blocked', 'waiting'].includes(p.state)) throw new Error(`${p.id} is ${p.state}, so it is not written again`);
      const change = rest.slice(1).join(' ').trim();
      // Words given earlier with `change` are kept when none are given now.
      if (p.state !== 'drafting' || change) store.changePost(p.id, ({ problems: _, ...x }) => ({ ...x, state: 'drafting', ...(change ? { problems: [change] } : {}) }), now(), change ? `asked to change: ${change}` : 'asked to be written again');
      const r = await writePost(deps(), p.id);
      out(r === 'later' || r === 'busy' ? store.post(p.id).history.at(-1)!.what : postLines(store.post(p.id)).join('\n'));
      return r === 'waiting' ? 0 : 1;
    }
    if (sub === 'edit') {
      const text = f.one('text'), title = f.one('title');
      if (text === undefined && title === undefined) throw new Error('say the new words: --text "..." or --title "..."');
      const p = await editPost(deps(), rest[0] ?? '', person(root, f, io) ?? 'the person at this computer', f.one('account') ?? '', { ...(text !== undefined ? { text } : {}), ...(title !== undefined ? { title } : {}) });
      syncJob(root, store, now());
      out(postLines(p).join('\n'));
      return p.state === 'waiting' ? 0 : 1;
    }
    if (sub === 'approve' || sub === 'change' || sub === 'reject') {
      const env = io.env ?? process.env;
      if (env.CLAUDECODE || env.ONECREW_AGENT) throw new Error('refused: a person answers for what the company says; run this yourself, in a terminal');
      const id = rest[0] ?? '';
      const by = person(root, f, io);
      const a: AnswerInput = { ...(by ? { who: { id: by } } : {}), via: 'the terminal' };
      if (sub === 'approve') {
        const p = store.post(id);
        const v = latest(p);
        if (!f.has('yes')) {
          for (const l of preview(root, p)) out(l);
          out(v && p.state === 'waiting' ? `Nothing was approved. To approve exactly this: onecrew social approve ${id} --version ${v.n} --yes${by ? ` --by ${by}` : ''}` : `${id} is ${p.state}; there is nothing to approve.`);
          return 0;
        }
        const seen = p.versions.find((x) => String(x.n) === f.one('version'));
        if (!seen) throw new Error(`say which version you read: --version ${v?.n ?? 1}`);
        const done = approvePost(deps(), id, { ...a, hash: seen.hash });
        out(done.state === 'approved' ? `${id} is approved and goes out ${when(done.slot)}.` : `${id} has your approval and waits for a second person's.`);
        return 0;
      }
      const words = rest.slice(1).join(' ');
      if (sub === 'reject') { rejectPost(deps(), id, words, a); out(`${id} is rejected and is not published.`); } else { askForChange(deps(), id, words, a); out(`${id} is written again at the next tick, or now with: onecrew social write ${id}`); }
      syncJob(root, store, now());
      return 0;
    }
    if (sub === 'plan') return planCommand(rest, f, store, root, io, json);
    if (sub === 'accounts') return await accountsCommand(rest, f, deps(), root, io, json);
    if (sub === 'app') return await appCommand(rest, f, deps(), root, io);
    if (sub === 'secret') return await secretCommand(rest, deps(), io);
    if (sub === 'retry') { out(postLines(retryPost(deps(), rest[0] ?? '')).join('\n')); out('It goes out at the next look, within 15 minutes, or now with: onecrew social tick'); return 0; }
    if (sub === 'look') { const all = await lookPost(deps(), rest[0] ?? ''); for (const l of all) out(`${l.account}: ${l.is === 'there' ? 'still there' : 'gone from the platform'}`); if (!all.length) out('it is not published anywhere'); return 0; }
    if (sub === 'remove') { const by = person(root, f, io); const gone = await removePost(deps(), rest[0] ?? '', { ...(f.one('account') ? { account: f.one('account')! } : {}), ...(by ? { who: { id: by } } : {}) }); out(`Taken down on ${gone.join(', ')}.`); return 0; }
    if (sub === 'pause' || sub === 'resume') {
      store.paused = sub === 'pause';
      out(store.paused ? 'Paused: nothing is published until onecrew social resume. Drafts and approvals go on.' : 'Resumed: approved posts are published at their slot again.');
      return 0;
    }
    if (sub === 'list') {
      const posts = store.posts().filter((p) => f.has('all') || !['rejected', 'skipped'].includes(p.state));
      if (json) { out(JSON.stringify({ paused: store.paused, posts }, null, 2)); return 0; }
      if (store.paused) out('Publishing is paused: onecrew social resume starts it again.');
      if (!posts.length) out('no posts yet; plan one with: onecrew social plan add "<topic>" --to linkedin:<name> --at "weekly mon 09:00"');
      for (const p of posts) out(`${p.id}  ${p.state.padEnd(9)} ${when(p.slot)}  ${p.topic}  ${p.accounts.join(', ')}`);
      return 0;
    }
    if (sub === 'show') {
      const p = store.post(rest[0] ?? '');
      out(json ? JSON.stringify(p, null, 2) : postLines(p).join('\n'));
      return 0;
    }
    if (sub === 'tick') {
      const done = await tick(deps());
      syncJob(root, store, now());
      out(json ? JSON.stringify(done) : tickedText(done));
      return 0;
    }
    out(SOCIAL_HELP);
    return 2;
  } catch (e) {
    out((e as Error).message);
    return 1;
  } finally { store?.close(); }
}

function planCommand(rest: string[], f: Flags, store: SocialStore, root: string, io: SocialIO, json: boolean): number {
  const now = (io.now ?? Date.now)();
  const out = io.out;
  const [what = 'list', id = ''] = rest;
  const row = (p: Plan) => ({ ...p, next: p.paused ? null : upcoming(p, now) ?? null });
  if (what === 'list') {
    const plans = store.plans();
    if (json) { out(JSON.stringify({ paused: store.paused, plans: plans.map(row) }, null, 2)); return 0; }
    if (!plans.length) out('no post plans; add one with: onecrew social plan add "<topic>" --to linkedin:<name> --at "weekly mon 09:00"');
    for (const p of plans) out(planLine(p, upcoming(p, now)));
    return 0;
  }
  if (what === 'show') { const p = store.plan(id); out(json ? JSON.stringify(row(p), null, 2) : planLines(p, upcoming(p, now)).join('\n')); return 0; }
  if (what === 'pause' || what === 'resume') {
    store.changePlan(id, ({ paused: _, ...p }) => (what === 'pause' ? { ...p, paused: true } : p));
    out(what === 'pause' ? `${id} is paused: no new posts are drafted from it.` : `${id} is on again.`);
    return 0;
  }
  if (what === 'remove') { store.removePlan(id); syncJob(root, store, now); out(`${id} is removed. Posts already made from it stay.`); return 0; }
  if (what !== 'add') { out(SOCIAL_HELP); return 2; }
  const owner = person(root, f, io);
  const media: MediaWanted = {
    ...(f.has('asset') ? { assets: f.all('asset') } : {}), ...(f.has('brand') ? { brand: true } : {}),
    ...(f.has('clip') ? { clips: f.all('clip').map(clip) } : {}), ...(f.has('generate') ? { generate: true } : {}),
  };
  const sources: Source[] = [
    ...f.all('search').map((query): Source => ({ kind: 'search', query })),
    ...f.all('doc').map((path): Source => ({ kind: 'document', path })),
    ...(f.has('releases') ? [{ kind: 'releases' } satisfies Source] : []),
    ...f.all('work').map((label): Source => ({ kind: 'work', ...(label ? { label } : {}) })),
  ];
  const at = f.one('at');
  if (!at) throw new Error('say when: --at "once 2027-01-10 09:00" or --at "weekly mon 09:00"');
  const plan = store.addPlan(planFrom(root, {
    topic: rest.slice(1).join(' '), sources, accounts: f.all('to').flatMap((x) => x.split(',')).filter(Boolean), at, media,
    ...(f.has('tone') ? { tone: f.one('tone')! } : {}), ...(f.has('lead') ? { leadMinutes: minutes(f.one('lead')!) } : {}),
    ...(f.has('late') ? { late: f.one('late')! } : {}), ...(owner ? { owner } : {}), ...(f.has('scope') ? { scope: f.one('scope')! } : {}),
  }, now));
  const scheduled = syncJob(root, store, now);
  if (json) { out(JSON.stringify(row(plan), null, 2)); return 0; }
  for (const l of planLines(plan, upcoming(plan, now))) out(l);
  if (scheduled) out('The schedule now looks for posts every 15 minutes. It runs while onecrew serves it: onecrew schedule install keeps that going.');
  return 0;
}

/** Until when an account's sign-in lasts, in words. */
export function accountState(a: Account): string {
  if (a.ended) return `signed out: ${a.ended}`;
  const until = a.renews ? a.refreshUntil : a.expiresAt;
  return until === undefined ? 'signed in' : `signed in until ${when(until)}`;
}

async function accountsCommand([what = 'list', id = '']: string[], f: Flags, d: Deps, root: string, io: SocialIO, json: boolean): Promise<number> {
  const out = io.out;
  const said = (a: Account): string => `${a.id} is connected to ${a.label}.`;
  const who = (): { who?: { id: string } } => { const by = person(root, f, io); return by ? { who: { id: by } } : {}; };
  if (what === 'list') {
    const all = d.store.accounts();
    if (json) { out(JSON.stringify(all, null, 2)); return 0; }
    for (const a of all) out(`${a.id.padEnd(24)} ${a.label}  ${accountState(a)}`);
    if (!all.length) out('no account is connected; connect one with: onecrew social accounts connect linkedin:<name>');
    return 0;
  }
  if (what === 'connect') {
    const s = beginConnect(d, id, { ...(f.one('page') ? { page: f.one('page')! } : {}), ...who() });
    out(`Sign in and allow it here:\n${s.url}`);
    if (f.has('paste') || !s.returns) {
      out('Then copy the address your browser ended on, also when the page did not load, and run:\nonecrew social accounts finish "<that address>"');
      return 0;
    }
    const r = await waitForReturn(s.redirect, (address) => finishConnect(d, address), { said, ready: () => (io.open ?? openAddress)(s.url) });
    out(said(r));
    return 0;
  }
  if (what === 'finish') { out(said(await finishConnect(d, id))); return 0; }
  if (what === 'check') { await accessToken(d, id); out(`${id} works: ${accountState(d.store.account(id))}`); return 0; }
  if (what === 'disconnect') {
    const r = await disconnect(d, id, who().who);
    const plans = d.store.plans().filter((p) => (p.accounts as string[]).includes(id));
    out(`${id} is forgotten here.${r.revoked ? ' Its sign-in was taken back at the platform.' : ` Also remove the app in your settings at the platform${r.why ? `, because taking it back failed: ${r.why}` : ', which has no other way'}.`}`);
    if (plans.length) out(`Still planned for it: ${plans.map((p) => p.id).join(', ')}. Those posts wait until it is connected again.`);
    return 0;
  }
  throw new Error(`accounts ${what} is not one of connect, finish, check, disconnect`);
}

/** Reads a secret from a pipe, or from the terminal without showing it. */
async function secretLine(): Promise<string> {
  const input = process.stdin;
  let text = '';
  if (!input.isTTY) { for await (const part of input) text += String(part); return text.trim(); }
  process.stdout.write('Type or paste it, then press Enter (it is not shown): ');
  input.setRawMode(true);
  try {
    for await (const part of input) {
      const s = String(part), end = s.search(/[\r\n\u0003\u0004]/);
      if (end >= 0) { if (s[end] === '\u0003') throw new Error('nothing was kept'); text += s.slice(0, end); break; }
      // Backspace takes the last character back.
      for (const c of s) text = c === '\u007f' || c === '\b' ? text.slice(0, -1) : text + c;
    }
  } finally { input.setRawMode(false); process.stdout.write('\n'); }
  return text.trim();
}
async function appCommand([what, platform = '', clientId = '']: string[], f: Flags, d: Deps, root: string, io: SocialIO): Promise<number> {
  if (what === undefined || what === 'list') {
    for (const p of PLATFORMS) {
      const h = appHelp(d, p);
      let state = 'ready';
      try { appFor(d, p); } catch { state = 'not set'; }
      io.out(`${p.padEnd(10)} ${state.padEnd(8)} register at ${h.register}; return address ${h.redirect}`);
    }
    return 0;
  }
  const p = PLATFORMS.find((x) => x === platform);
  if (what !== 'set' || !p || !clientId) throw new Error(`onecrew social app set <platform> <client id>, with a platform of ${PLATFORMS.join(', ')}`);
  const by = person(root, f, io), secret = await (io.secretLine ?? secretLine)();
  setApp(d, p, { clientId, ...(secret ? { secret } : {}) }, by ? { id: by } : undefined);
  io.out(`The ${p} app is kept. Connect an account with: onecrew social accounts connect ${p}:<name>`);
  return 0;
}
async function secretCommand([what, name = '']: string[], d: Deps, io: SocialIO): Promise<number> {
  if (!SECRET_ENV.test(name) || (what !== 'set' && what !== 'remove')) throw new Error('onecrew social secret set <NAME> or remove <NAME>, with the name your settings use, such as LINKEDIN_SECRET');
  const secrets = d.secrets ?? secretStore(d.home ?? dataHome(), d.env);
  if (what === 'remove') { secrets.delete(name); io.out(`${name} is forgotten.`); return 0; }
  secrets.set(name, await (io.secretLine ?? secretLine)());
  io.out(`${name} is kept in ${secrets.id === 'vault' ? 'the encrypted file of this server' : 'this computer\'s secret store'}.`);
  return 0;
}
