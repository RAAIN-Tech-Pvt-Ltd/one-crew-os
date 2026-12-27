import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { emailData, sendEmail, sendSlack, smtpOf, smtpSync, type SmtpSend } from '../src/core/delivery/channels.ts';
import { deliverCommand } from '../src/core/delivery/cli.ts';
import { BUILT, checkConfig, type Config, type Message, type Target } from '../src/core/delivery/router.ts';
import type { postSync } from '../src/core/delivery/sync-io.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-chan-${p}-`));
const msg = (o: Partial<Message> = {}): Message => ({ key: 'k1', source: 'qa', kind: 'finding', severity: 'high', title: 'Checkout test fails', scopes: ['company'], item: 'I-0001', link: 'https://example.test/run/7', ...o });
const HOOK = 'https://hooks.slack.com/services/T000/B000/abcDEF123';
const slack: Target = { name: 'team', kind: 'slack', secretEnv: 'CREW_SLACK' };
const mail: Target = { name: 'mail', kind: 'email', secretEnv: 'CREW_MAIL', to: 'dana@acme.test, lee@acme.test', from: 'crew@acme.test', smtp: 'smtp.acme.test' };
const check = (t: Target): string => checkConfig({ version: 1, targets: [t], rules: [] }).join('\n');

test('slack and email are built targets whose settings are checked and whose secrets stay out of the file', () => {
  assert.ok((BUILT as readonly string[]).includes('slack') && (BUILT as readonly string[]).includes('email'));
  assert.equal(check(slack), '');
  assert.equal(check(mail), '');
  assert.equal(check({ ...mail, smtp: 'smtp.acme.test:465', user: 'crew-bot' }), '');
  assert.equal(check({ ...mail, to: 'secretary@acme.test' }), '', 'an address is not taken for a secret because of a word in it');
  assert.match(check({ name: 'team', kind: 'slack' }), /needs --secret-env/);
  assert.match(check({ ...mail, secretEnv: undefined }), /needs --secret-env/);
  assert.match(check({ ...mail, to: 'dana' }), /needs --to/);
  assert.match(check({ ...mail, to: 'dana@acme.test\r\nRCPT TO:<x@evil.test>' }), /needs --to/, 'a line break cannot sneak a command to the mail server');
  assert.match(check({ ...mail, to: 'dana@acme.test, nobody' }), /needs --to/, 'every address is checked, not only the first');
  assert.match(check({ ...mail, from: 'x\r\nQUIT\r\ny@acme.test' }), /needs --from/);
  assert.match(check({ ...mail, from: undefined }), /needs --from/);
  assert.match(check({ ...mail, smtp: undefined }), /needs --smtp/);
  assert.match(check({ ...mail, smtp: 'smtp.acme.test:99999' }), /needs --smtp/);
  assert.match(check({ ...mail, smtp: 'https://smtp.acme.test' }), /needs --smtp|looks like a secret/);
  assert.match(check({ ...mail, user: 'a b' }), /--user/);
  assert.match(check({ ...slack, path: HOOK }), /looks like a secret or an address/);

  const root = tmp('root');
  const out: string[] = [];
  const run = (a: string[]): number => deliverCommand(a, root, (l) => out.push(l)) as number;
  assert.equal(run(['target', 'add', 'mail', '--kind', 'email', '--to', 'dana@acme.test', '--from', 'crew@acme.test', '--smtp', 'smtp.acme.test:465', '--secret-env', 'CREW_MAIL']), 0, out.join('\n'));
  assert.equal(run(['target', 'add', 'team', '--kind', 'slack', '--secret-env', 'CREW_SLACK']), 0, out.join('\n'));
  assert.equal(run(['target', 'add', 'bad', '--kind', 'slack', '--secret-env', HOOK]), 1, 'a webhook address in place of a variable name is refused');
  const saved = (JSON.parse(readFileSync(join(root, '.onecrew', 'delivery.json'), 'utf8')) as Config).targets;
  assert.deepEqual(saved, [{ name: 'mail', kind: 'email', to: 'dana@acme.test', from: 'crew@acme.test', smtp: 'smtp.acme.test:465', secretEnv: 'CREW_MAIL' }, { name: 'team', kind: 'slack', secretEnv: 'CREW_SLACK' }]);
  out.length = 0;
  assert.equal(run(['targets']), 0);
  assert.match(out.join('\n'), /mail {2}email {2}to dana@acme\.test through smtp\.acme\.test:465/);
});

test('slack posts the text to the webhook from the environment, escaped, and keeps the address out of any error', () => {
  const calls: { url: string; body: string }[] = [];
  const ok: typeof postSync = (url, _h, body) => { calls.push({ url, body }); return { status: 200, text: 'ok' }; };
  assert.throws(() => sendSlack(slack, 'x', {}, ok), /set the CREW_SLACK environment variable to the Slack webhook address/);
  assert.throws(() => sendSlack(slack, 'x', { CREW_SLACK: 'https://evil.test/services/x' }, ok), /CREW_SLACK is not a Slack webhook address/);
  assert.throws(() => sendSlack({ name: 'team', kind: 'slack' }, 'x', { CREW_SLACK: HOOK }, ok), /needs --secret-env/, 'a hand-edited file is checked again');
  assert.equal(calls.length, 0, 'nothing is sent until the address is right');
  sendSlack(slack, '[high] <b> & co (from qa, Inbox I-0001)', { CREW_SLACK: ` ${HOOK}\n` }, ok);
  assert.deepEqual(calls, [{ url: HOOK, body: JSON.stringify({ text: '[high] &lt;b&gt; &amp; co (from qa, Inbox I-0001)' }) }]);
  for (const [answer, why] of [[{ status: 404, text: `no_service ${HOOK}` }, /Slack answered 404: no_service/], [{ status: 0, text: '', error: `ENOTFOUND ${HOOK}` }, /Slack was not reached: ENOTFOUND/]] as const) {
    assert.throws(() => sendSlack(slack, 'x', { CREW_SLACK: HOOK }, () => answer), (e: Error) => why.test(e.message) && !e.message.includes('abcDEF123'), 'the webhook address is a secret');
  }
});

test('an email carries the title, the source and how to answer it, with headers that cannot be broken into', () => {
  assert.deepEqual(smtpOf(mail), { host: 'smtp.acme.test', port: 587, secure: false });
  assert.deepEqual(smtpOf({ ...mail, smtp: 'smtp.acme.test:465' }), { host: 'smtp.acme.test', port: 465, secure: true });
  const data = emailData(mail, msg({ title: 'Checkout\r\nBcc: x@evil.test fails' }), '[high] Checkout fails (from qa, Inbox I-0001) https://example.test/run/7', Date.UTC(2026, 11, 16, 9));
  const [head, body] = data.split('\r\n\r\n') as [string, string];
  const h = head.split('\r\n');
  assert.equal(h[0], 'From: OneCrew OS <crew@acme.test>');
  assert.equal(h[1], 'To: dana@acme.test, lee@acme.test');
  assert.equal(h[2], 'Subject: [high] Checkout Bcc: x@evil.test fails', 'a line break in a title stays on the subject line');
  assert.equal(h[3], 'Date: Wed, 16 Dec 2026 09:00:00 +0000');
  assert.match(h[4]!, /^Message-ID: <[0-9a-f]{24}@acme\.test>$/);
  assert.ok(!h.some((l) => l.startsWith('Bcc')));
  const text = Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString();
  assert.equal(text, '[high] Checkout fails (from qa, Inbox I-0001) https://example.test/run/7\n\nRead and answer it in OneCrew OS: onecrew inbox show I-0001\n\nSent by OneCrew OS delivery target mail.\n');
  assert.ok(body.split('\r\n').every((l) => l.length <= 76), 'body lines are short enough for any mail server');
  assert.match(emailData(mail, msg({ title: 'Prüfung fehlgeschlagen' }), 'x'), /^Subject: =\?UTF-8\?B\?/m);
  assert.match(emailData(mail, undefined, '3 messages from OneCrew OS:\n- a\n- b\n- c'), /^Subject: 3 messages from OneCrew OS\r$/m, 'a digest is one email that says how many');
});

test('an email goes to the mail server with the password from the environment, which never shows in an error', () => {
  const calls: Parameters<SmtpSend>[0][] = [];
  const smtp = (r: ReturnType<SmtpSend>): SmtpSend => (o) => { calls.push(o); return r; };
  assert.throws(() => sendEmail(mail, msg(), 'x', {}, smtp({ ok: true })), /set the CREW_MAIL environment variable to the email account's password/);
  assert.throws(() => sendEmail({ ...mail, to: 'nobody' }, msg(), 'x', { CREW_MAIL: 'pw' }, smtp({ ok: true })), /needs --to/);
  assert.equal(calls.length, 0);
  sendEmail(mail, msg(), 'x', { CREW_MAIL: 'hunter2' }, smtp({ ok: true }));
  assert.deepEqual({ ...calls[0], data: undefined }, { host: 'smtp.acme.test', port: 587, secure: false, user: 'crew@acme.test', pass: 'hunter2', from: 'crew@acme.test', to: ['dana@acme.test', 'lee@acme.test'], data: undefined });
  sendEmail({ ...mail, user: 'crew-bot' }, msg(), 'x', { CREW_MAIL: 'hunter2' }, smtp({ ok: true }));
  assert.equal(calls[1]!.user, 'crew-bot');
  assert.throws(() => sendEmail(mail, msg(), 'x', { CREW_MAIL: 'hunter2' }, smtp({ ok: false, error: 'sign-in refused: 535 bad hunter2' })), (e: Error) => /the email was not sent: sign-in refused: 535/.test(e.message) && !e.message.includes('hunter2'));
});

// A stand-in mail server in its own process, because the sender waits for the whole conversation. It writes down each
// command and whether the connection was encrypted when it came.
const SERVER = `import net from 'node:net'; import tls from 'node:tls'; import fs from 'node:fs';
const [mode, key, cert, log] = process.argv.slice(1);
const ctx = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
const seen = [];
const serve = (s, secure) => {
  let buf = ''; let data = false;
  const w = (l) => s.write(l + '\\r\\n');
  const on = (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\\r\\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (line === '.') { data = false; seen.push({ cmd: 'END', secure }); w('250 queued'); } else seen.push({ line, secure }); continue; }
      const cmd = line.split(' ')[0].toUpperCase();
      seen.push({ cmd, arg: line.slice(cmd.length + 1), secure });
      fs.writeFileSync(log, JSON.stringify(seen));
      if (cmd === 'EHLO') w(mode === 'starttls' && !secure ? '250-stand-in\\r\\n250 STARTTLS' : '250-stand-in\\r\\n250 AUTH PLAIN');
      else if (cmd === 'STARTTLS') { w('220 go'); s.removeListener('data', on); const t = new tls.TLSSocket(s, { isServer: true, ...ctx }); t.setEncoding('utf8'); serve(t, true); return; }
      else if (cmd === 'AUTH') w(Buffer.from(line.slice(11), 'base64').toString() === '\\u0000crew@acme.test\\u0000hunter2' ? '235 ok' : '535 no');
      else if (cmd === 'DATA') { data = true; w('354 go'); }
      else if (cmd === 'QUIT') { w('221 bye'); fs.writeFileSync(log, JSON.stringify(seen)); s.end(); }
      else w('250 ok');
    }
    fs.writeFileSync(log, JSON.stringify(seen));
  };
  s.setEncoding('utf8'); s.on('data', on); s.on('error', () => {});
};
const srv = mode === 'implicit' ? tls.createServer(ctx, (s) => { serve(s, true); s.write('220 ready\\r\\n'); }) : net.createServer((s) => { serve(s, false); s.write('220 ready\\r\\n'); });
srv.listen(0, 'localhost', () => console.log(srv.address().port));`;

const haveOpenssl = ((): boolean => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('the real mail conversation signs in only over an encrypted connection', { skip: !haveOpenssl && 'openssl is not installed' }, async (t) => {
  const dir = tmp('tls');
  const key = join(dir, 'key.pem'); const cert = join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const ca = readFileSync(cert, 'utf8');
  const start = async (mode: string): Promise<{ port: number; log: string }> => {
    const log = join(dir, `${mode}.json`);
    const p = spawn(process.execPath, ['--input-type=module', '-e', SERVER, mode, key, cert, log], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => p.kill());
    const port = await new Promise<string>((ok) => p.stdout.once('data', (d: Buffer) => ok(d.toString().trim())));
    return { port: Number(port), log };
  };
  // The stand-in rewrites its log as it goes, so a read can catch it half written; what was read whole before counts then.
  const whole = new Map<string, { cmd?: string; arg?: string; line?: string; secure: boolean }[]>();
  const seen = (log: string): { cmd?: string; arg?: string; line?: string; secure: boolean }[] => { try { whole.set(log, JSON.parse(readFileSync(log, 'utf8'))); } catch { /* half written, or not there yet */ } return whole.get(log) ?? []; };
  const until = async (log: string, done: (e: { cmd?: string }[]) => boolean) => { for (let i = 0; i < 40 && !done(seen(log)); i++) await new Promise((ok) => setTimeout(ok, 50)); };
  const send = (port: number, secure: boolean, pass = 'hunter2'): ReturnType<SmtpSend> => smtpSync({ host: 'localhost', port, secure, user: 'crew@acme.test', pass, from: 'crew@acme.test', to: ['dana@acme.test', 'lee@acme.test'], data: emailData(mail, msg(), 'hello'), ca });

  const st = await start('starttls');
  assert.deepEqual(send(st.port, false), { ok: true });
  // The sender leaves once the mail is accepted, so the stand-in may still be writing down the goodbye.
  await until(st.log, (l) => l.some((e) => e.cmd === 'QUIT'));
  const s1 = seen(st.log).filter((e) => e.cmd);
  assert.deepEqual(s1.map((e) => e.cmd), ['EHLO', 'STARTTLS', 'EHLO', 'AUTH', 'MAIL', 'RCPT', 'RCPT', 'DATA', 'END', 'QUIT']);
  assert.ok(s1.slice(2).every((e) => e.secure), 'everything after STARTTLS, the password first, is encrypted');
  assert.deepEqual(s1.filter((e) => e.cmd === 'RCPT').map((e) => e.arg), ['TO:<dana@acme.test>', 'TO:<lee@acme.test>']);
  assert.ok(seen(st.log).some((e) => e.line?.startsWith('Subject: [high] Checkout test fails')));
  const bad = send(st.port, false, 'wrong');
  assert.equal(bad.ok, false); assert.match(bad.error!, /sign-in refused: 535/);

  const im = await start('implicit');
  assert.deepEqual(send(im.port, true), { ok: true });
  await until(im.log, (l) => l.some((e) => e.cmd === 'QUIT'));
  assert.ok(seen(im.log).length && seen(im.log).every((e) => e.secure));

  const plain = await start('plain');
  const r = send(plain.port, false);
  assert.equal(r.ok, false); assert.match(r.error!, /does not offer STARTTLS/);
  await until(plain.log, (l) => l.length > 0);
  assert.deepEqual(seen(plain.log).map((e) => e.cmd), ['EHLO'], 'no password is sent to a server that will not encrypt');

  assert.match(smtpSync({ host: 'localhost', port: st.port, secure: false, user: 'u', pass: 'p', from: 'a@b.test', to: ['c@d.test'], data: 'x' }).error!, /the mail server's certificate could not be checked \(DEPTH_ZERO_SELF_SIGNED_CERT\)/, 'a server whose certificate does not check out is not trusted');
});
