/**
 * A stand-in for the platform tools and Maestro, with the shop app on it: adb, emulator, xcrun, java and maestro all come
 * here and share one state file. It answers as the real ones do, as far as a run asks.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [tool, ...a] = process.argv.slice(2), dir = process.env.QA_PHONE, file = join(dir, 'state.json');
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const change = (f) => { const s = read(); f(s); writeFileSync(`${file}.${process.pid}`, JSON.stringify(s)); renameSync(`${file}.${process.pid}`, file); return s; };
/** What was asked goes to a file of its own, because several of these run at once. */
const asked = (line) => appendFileSync(join(dir, 'asked.log'), `${line}\n`);
const out = (t) => process.stdout.write(t);
const start = (s, screen = 'sign-in') => Object.assign(s, { open: true, screen, focus: '', email: '', password: '', coupon: '', total: 20 });

const screens = (s) => (s.screen === 'sign-in'
  ? [{ txt: 'Welcome' }, { txt: s.email || 'Email', rid: 'email' }, { hint: 'Password', txt: '•'.repeat(s.password.length), rid: 'password' }, { txt: 'Sign in' }, ...(s.error ? [{ txt: s.error }] : [])]
  : [{ txt: 'Cart' }, { hint: 'Coupon', txt: s.coupon, rid: 'coupon' }, { a11y: 'Apply' }, { txt: `Total: $${s.total}` }]);

function act(line, env) {
  const [, name, rest] = /^- (\w+)(?::\s*(.*))?$/.exec(line[0]), fields = Object.fromEntries(line.slice(1).map((l) => /^\s+(\w+): (.*)$/.exec(l)).map(([, k, v]) => [k, JSON.parse(v)]));
  const value = rest ? JSON.parse(rest).replace(/\$\{(\w+)\}/g, (_, n) => env[n] ?? 'undefined') : undefined;
  change((s) => {
    s.did.push(name);
    if (name === 'tapOn') {
      const like = new RegExp(`^(?:${fields.text ?? fields.id})$`, 'i'), found = screens(s).find((e) => (fields.id ? like.test(e.rid ?? '') : [e.txt, e.a11y, e.hint].some((t) => t !== undefined && like.test(t))));
      if (!found) throw new Error(`Element not found: ${fields.text ? `Text matching regex: ${fields.text}` : `Id matching regex: ${fields.id}`}`);
      if (found.rid) s.focus = found.rid;
      if (found.txt === 'Sign in') { if (s.email === 'tester@acme.dev' && s.password === 'hunter2-of-the-test') s.screen = 'cart'; else s.error = 'Wrong email or password'; }
      if (found.a11y === 'Apply' && s.coupon === 'SAVE5' && !s.broken) s.total = 15;
    } else if (name === 'inputText') s[s.focus] += value;
    else if (name === 'openLink') s.screen = 'cart';
    else if (name === 'launchApp') start(s);
  });
}

/** The part of Appium with the XCUITest driver that a run uses. */
function serve(port) {
  const key = 'element-6066-11e4-a52e-4f735466cecf';
  createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const b = raw ? JSON.parse(raw) : {}, path = req.url.replace(/^\/session\/s1/, ''), end = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ value })); };
      const all = screens(read()), names = (e) => [e.txt, e.a11y, e.hint, e.rid].filter(Boolean);
      try {
        if (req.url === '/session') { asked(`appium ${JSON.stringify(b.capabilities.alwaysMatch)}`); change((s) => { start(s); }); return end({ sessionId: 's1' }); }
        if (path === '/elements') { const w = JSON.parse(/== ?(?:\[c\] )?("(?:[^"\\]|\\.)*")/.exec(b.value.replace('visible == 1', ''))[1]); return end(all.flatMap((e, i) => (names(e).includes(w) ? [{ [key]: String(i) }] : []))); }
        if (path === '/element/active') return end({ [key]: 'focus' });
        if (path.endsWith('/click')) { act(['- tapOn:', `    ${all[Number(path.split('/')[2])].rid ? 'id' : 'text'}: ${JSON.stringify((all[Number(path.split('/')[2])].rid ?? names(all[Number(path.split('/')[2])])[0]).replace(/\$/g, '\\$'))}`], {}); return end(null); }
        if (path.endsWith('/value')) { act([`- inputText: ${JSON.stringify(b.text)}`], {}); return end(null); }
        if (path === '/execute/sync') { change((s) => { s.did.push(b.script); if (b.script === 'mobile: activateApp') start(s); if (b.script === 'mobile: deepLink') s.screen = 'cart'; }); return end(null); }
        if (path === '/screenshot') return end(readFileSync(join(dir, `${read().screen}.png`)).toString('base64'));
        if (path === '/source') return end(`<AppiumAUT><XCUIElementTypeApplication type="x" name="Shop" label="Shop" visible="true" x="0" y="0" width="390" height="844">${all.map((e, i) => `<XCUIElementTypeOther type="y" name="${e.rid ?? ''}" label="${e.txt ?? e.a11y ?? ''}" value="${e.hint ?? ''}" visible="true" x="0" y="${i * 40}" width="390" height="40"/>`).join('')}<XCUIElementTypeOther type="y" label="Hidden" visible="false" x="0" y="0" width="1" height="1"/></XCUIElementTypeApplication></AppiumAUT>`);
        return end(req.url === '/status' ? { ready: true } : null);
      } catch (e) { return end({ error: 'unknown error', message: e.message }, 500); }
    });
  }).listen(port, '127.0.0.1');
}

/** The recorder of a phone: its pictures as H.264 in pieces of any size, then a still screen until it is interrupted. */
function record() {
  if (read().recorder === false) return;
  const film = readFileSync(new URL('screen.h264', import.meta.url));
  out(`${process.pid}\n`);
  let at = 0;
  const piece = setInterval(() => { out(film.subarray(at, at += 997)); if (at >= film.length) clearInterval(piece); }, 10);
  const still = setTimeout(() => process.exit(0), 30_000);
  process.once('SIGINT', () => { clearInterval(piece); clearTimeout(still); out(film.subarray(at)); });
}

if (tool === 'maestro') {
  // It adds what it was given to its answer, and a careless reader would pass that on.
  createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l), p = m.params ?? {}, say = (result) => out(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n`);
    const text = (t, isError = false) => say({ content: [{ type: 'text', text: t }], isError });
    if (m.method === 'initialize') return say({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'maestro', version: '1.0.0' } });
    if (m.method !== 'tools/call') return undefined;
    const x = p.arguments, known = read().id;
    if (x.device_id !== known) return text(`Device ${x.device_id} is not connected`, true);
    if (p.name === 'inspect_screen') return text(JSON.stringify({ ui_schema: { platform: 'android' }, elements: [{ b: '[0,0][1080,2400]', c: screens(read()) }] }));
    try {
      const [head, body] = x.yaml.split('\n---\n');
      if (!/^appId: \S+$/.test(head)) throw new Error('Config Section Required');
      const commands = [];
      for (const line of body.split('\n').filter(Boolean)) { if (line.startsWith('- ')) commands.push([line]); else commands.at(-1).push(line); }
      for (const c of commands) act(c, x.env);
      return text(JSON.stringify({ success: true, device_id: x.device_id, commands_executed: commands.length, message: 'Flow executed successfully', env_vars: x.env }));
    } catch (e) { return text(`Failed to run flow: ${e.message}`, true); }
  });
} else if (tool === 'appium') {
  if (a[0] === 'driver') out(JSON.stringify(read().driver === false ? {} : { xcuitest: { version: '10.0.0' } }));
  else serve(Number(a[a.indexOf('--port') + 1]));
} else if (tool === 'emulator') {
  if (a[0] === '-list-avds') out('Pixel_9\n');
  else { asked(`emulator ${a.join(' ')}`); change((s) => { s.online = true; }); setInterval(() => { if (!read().online) process.exit(0); }, 50); setTimeout(() => process.exit(0), 30_000); }
} else {
  asked(`${tool} ${a.join(' ')}`);
  const s = read(), line = a.join(' ');
  if (tool === 'adb') {
    const c = a[0] === '-s' ? a.slice(2) : a, w = c.join(' ');
    if (c[0] === 'devices') out(`List of devices attached\n${s.online ? `${s.id}\tdevice product:x model:${s.model} transport_id:1\n` : ''}`);
    else if (w === 'emu avd name') out('Pixel_9\r\nOK\r\n');
    else if (w === 'emu kill') change((x) => { x.online = false; });
    else if (w === 'shell getprop sys.boot_completed') out('1\n');
    else if (w.startsWith('shell pm path')) out(s.installed ? 'package:/data/app/base.apk\n' : '');
    else if (c[0] === 'install') { change((x) => { x.installed = true; }); out('Success\n'); }
    else if (w.startsWith('shell pm clear')) change((x) => start(x));
    else if (w.startsWith('shell monkey')) { change((x) => start(x)); out('Events injected: 1\n'); }
    else if (w.startsWith('shell am start')) { change((x) => start(x, 'cart')); out('Status: ok\n'); }
    else if (w.startsWith('shell pidof')) out('4242\n');
    else if (w.startsWith('shell date')) out('12-24 01:00:00.000\n');
    else if (c[0] === 'exec-out' && c[1].includes('screenrecord')) record();
    else if (w.startsWith('shell kill -2')) process.kill(Number(c[3]), 'SIGINT');
    else if (c[0] === 'exec-out') process.stdout.write(readFileSync(join(dir, `${s.screen}.png`)));
    else if (c[0] === 'logcat') out('12-24 01:00:01.000  4242  4242 I Shop: opened\n12-24 01:00:01.000  9  9 I Other: private\n12-24 01:00:02.000  4242  4242 D Shop: signed in with hunter2-of-the-test\n');
  } else if (tool === 'xcrun') {
    const [, c, , ...rest] = a;
    if (a[0] === 'xctrace') out(`== Devices ==\nMacBook Pro (00006001-000A1B2C3D4E5F60)\n${s.iphone ? 'Test phone (26.1) (00008130-001A2B3C4D5E6F70)\n' : ''}\n== Devices Offline ==\nOld phone (18.0) (00008101-001A2B3C4D5E6F70)\n\n== Simulators ==\niPhone 17 Simulator (26.1) (AAAA-1111)\n`);
    else if (c === 'list') out(JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-1': [{ name: 'iPhone 17', udid: s.id, state: s.online ? 'Booted' : 'Shutdown', isAvailable: true }] } }));
    else if (c === 'boot') change((x) => { x.online = true; });
    else if (c === 'shutdown') change((x) => { x.online = false; });
    else if (c === 'install') change((x) => { x.installed = true; });
    else if (c === 'uninstall') change((x) => { x.installed = false; });
    else if (c === 'get_app_container') { if (s.installed) out('/sim/Bundle/Shop.app\n'); else { process.stderr.write('No such file or directory\n'); process.exit(2); } }
    else if (c === 'launch') change((x) => start(x));
    else if (c === 'openurl') change((x) => start(x, 'cart'));
    else if (c === 'io' && rest[0] === 'recordVideo') { const still = setTimeout(() => process.exit(1), 30_000); process.once('SIGINT', () => { if (s.recorder !== false) writeFileSync(rest.at(-1), readFileSync(new URL('screen.mp4', import.meta.url))); clearTimeout(still); }); }
    else if (c === 'io') process.stdout.write(readFileSync(join(dir, `${s.screen}.png`)));
    else if (c === 'spawn' && rest[0] === 'log') out('2026-12-24 01:00:01 Shop[1] opened\n');
  } else if (line === '-version') process.stderr.write('openjdk 21\n');
}
