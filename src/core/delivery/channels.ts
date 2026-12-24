/**
 * The Slack and email delivery targets (issue 258), free like every other target. Each sends what every target gets, a
 * title, the source and the Inbox item, never a finding's detail or evidence. Their secrets come from the environment
 * variable the target names: the Slack webhook address, or the email account's password. The delivery file holds only
 * the variable's name.
 */
import { randomBytes } from 'node:crypto';
import { checkConfig, type Message, type Target } from './router.ts';
import { postSync, redact, runChild } from './sync-io.ts';

type Env = Record<string, string | undefined>;

/** Slack's incoming webhooks and workflow triggers; any other address is refused, so a wrong variable cannot send elsewhere. */
export const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/(services|triggers|workflows)\/[\w/-]+$/;

const secretOf = (target: Target, env: Env, what: string): string => {
  // The delivery file can be edited by hand, so the target is checked again before anything is sent.
  const wrong = checkConfig({ version: 1, targets: [target], rules: [] });
  if (wrong.length) throw new Error(wrong.join('; '));
  const v = target.secretEnv ? env[target.secretEnv]?.trim() : undefined;
  if (!v) throw new Error(`set the ${target.secretEnv ?? 'secret'} environment variable to ${what}`);
  return v;
};

/** Slack's own escaping: these three characters would otherwise become links or mentions. */
export const slackText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function sendSlack(target: Target, text: string, env: Env = process.env, post = postSync): void {
  const url = secretOf(target, env, 'the Slack webhook address');
  if (!SLACK_HOOK.test(url)) throw new Error(`${target.secretEnv} is not a Slack webhook address (https://hooks.slack.com/...)`);
  const r = post(url, { 'content-type': 'application/json' }, JSON.stringify({ text: slackText(text) }));
  if (r.status >= 200 && r.status < 300) return;
  throw new Error(redact(r.status ? `Slack answered ${r.status}${r.text ? `: ${r.text.slice(0, 80)}` : ''}` : `Slack was not reached: ${r.error ?? 'no answer'}`, url));
}

/** Where an email target sends from: the server, its port, and whether TLS starts at once (465) or by STARTTLS. */
export function smtpOf(target: Target): { host: string; port: number; secure: boolean } {
  const [host, port = '587'] = (target.smtp ?? '').split(':');
  const p = Number(port);
  return { host: host!, port: p, secure: p === 465 };
}

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim();
const header = (s: string): string => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

/** The whole email, headers and body, in the form the server takes after DATA. */
export function emailData(target: Target, m: Message | undefined, text: string, now = Date.now()): string {
  const subject = oneLine(m ? `[${m.severity}] ${m.title}` : text.split('\n')[0]!.replace(/:$/, '')).slice(0, 200);
  const how = m?.item ? `\n\nRead and answer it in OneCrew OS: onecrew inbox show ${m.item}` : '';
  const domain = target.from!.split('@')[1]!;
  const body = Buffer.from(`${text}${how}\n\nSent by OneCrew OS delivery target ${target.name}.\n`).toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: OneCrew OS <${target.from}>`,
    `To: ${target.to!.split(',').map((a) => a.trim()).join(', ')}`,
    `Subject: ${header(subject)}`,
    `Date: ${new Date(now).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n').replace(/^\./gm, '..');
}

/**
 * The SMTP conversation, run in the child: TLS from the start on port 465, otherwise STARTTLS, which must be offered;
 * the password is never sent over a connection that is not encrypted. `ca` is for tests only.
 */
const SMTP = `import net from 'node:net';
import tls from 'node:tls';
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', async () => {
  const o = JSON.parse(input);
  let sock; let buf = ''; let waiting = null;
  const done = (v) => { process.stdout.write(JSON.stringify(v)); try { sock && sock.destroy(); } catch {} process.exit(0); };
  const take = () => {
    if (!waiting) return;
    const lines = buf.split('\\r\\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\\d{3} /.test(lines[i]) || /^\\d{3}$/.test(lines[i])) {
        const reply = lines.slice(0, i + 1);
        buf = lines.slice(i + 1).join('\\r\\n');
        const w = waiting; waiting = null;
        w({ code: Number(reply[i].slice(0, 3)), text: reply.map((l) => l.slice(4)).join('\\n') });
        return;
      }
    }
  };
  const listen = (s) => { s.setEncoding('utf8'); s.on('data', (d) => { buf += d; take(); }); s.on('error', (e) => done({ ok: false, error: /CERT|SELF_SIGNED|ALTNAME/.test(e.code || '') ? "the mail server's certificate could not be checked (" + e.code + ')' : e.code || e.message })); };
  const reply = () => new Promise((ok) => { waiting = ok; take(); });
  const say = async (line, want) => {
    sock.write(line + '\\r\\n');
    const r = await reply();
    if (!want.includes(r.code)) done({ ok: false, code: r.code, error: (line.startsWith('AUTH') ? 'sign-in' : line.split(' ')[0]) + ' refused: ' + r.code + ' ' + r.text.split('\\n')[0].slice(0, 120) });
    return r;
  };
  const opts = { host: o.host, port: o.port, servername: o.host, ...(o.ca ? { ca: o.ca } : {}) };
  setTimeout(() => done({ ok: false, error: 'the mail server took too long' }), 40000).unref();
  sock = o.secure ? tls.connect(opts) : net.connect({ host: o.host, port: o.port });
  listen(sock);
  let r = await reply();
  if (r.code !== 220) done({ ok: false, code: r.code, error: 'the mail server did not greet: ' + r.code });
  r = await say('EHLO onecrew.local', [250]);
  if (!o.secure) {
    if (!/^STARTTLS$/im.test(r.text)) done({ ok: false, error: 'the mail server does not offer STARTTLS, so the password would go unencrypted; use port 465 or a server with STARTTLS' });
    await say('STARTTLS', [220]);
    const plain = sock; plain.removeAllListeners('data');
    sock = tls.connect({ ...opts, socket: plain });
    listen(sock);
    await new Promise((ok) => sock.once('secureConnect', ok));
    await say('EHLO onecrew.local', [250]);
  }
  await say('AUTH PLAIN ' + Buffer.from('\\u0000' + o.user + '\\u0000' + o.pass).toString('base64'), [235]);
  await say('MAIL FROM:<' + o.from + '>', [250]);
  for (const to of o.to) await say('RCPT TO:<' + to + '>', [250, 251]);
  await say('DATA', [354]);
  await say(o.data + '\\r\\n.', [250]);
  sock.write('QUIT\\r\\n');
  done({ ok: true });
});`;

export type SmtpSend = (o: { host: string; port: number; secure: boolean; user: string; pass: string; from: string; to: string[]; data: string; ca?: string }) => { ok: boolean; error?: string; code?: number };
export const smtpSync: SmtpSend = (o) => {
  const r = runChild<{ ok: boolean; error?: string; code?: number }>(SMTP, o, 60_000);
  return 'ok' in r ? r : { ok: false, error: r.error };
};

export function sendEmail(target: Target, m: Message | undefined, text: string, env: Env = process.env, smtp: SmtpSend = smtpSync, now = Date.now()): void {
  const pass = secretOf(target, env, "the email account's password");
  const r = smtp({ ...smtpOf(target), user: target.user ?? target.from!, pass, from: target.from!, to: target.to!.split(',').map((a) => a.trim()), data: emailData(target, m, text, now) });
  if (!r.ok) throw new Error(redact(`the email was not sent: ${r.error ?? 'no answer'}`, pass));
}
