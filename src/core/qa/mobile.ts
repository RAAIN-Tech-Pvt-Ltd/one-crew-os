/**
 * An app on a phone under test (issues 398 and 399). The agent gets a handful of actions a finger does, and each becomes
 * one Maestro command, so it cannot reach another app, run a script or open an address the settings do not name.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Case } from './cases.ts';
import type { Driver } from './carry.ts';
import { Film } from './cast.ts';
import { liveVideo } from './stream.ts';
import { McpClient, said, textOf, type Tool, type ToolResult } from './mcp.ts';
import { maestroFile, type Phone } from './phone.ts';
import type { Ready } from './prepare.ts';
import { scrub } from './web.ts';

/** One Maestro command: its name alone, with one value, or with fields. */
export type Command = [name: string, value?: string | number | Record<string, string | number | Record<string, string | number>>];
const q = (v: string | number): string => (typeof v === 'number' ? String(v) : JSON.stringify(v));
/** The lines of a Maestro flow for it. */
export function flowLines([name, value]: Command): string[] {
  if (value === undefined) return [`- ${name}`];
  if (typeof value !== 'object') return [`- ${name}: ${q(value)}`];
  return [`- ${name}:`, ...Object.entries(value).flatMap(([k, v]) => (typeof v === 'object' ? [`    ${k}:`, ...Object.entries(v).map(([a, b]) => `      ${a}: ${q(b)}`)] : [`    ${k}: ${q(v)}`]))];
}
/** The command such lines are; anything Maestro knows beyond that is refused. */
export function commandIn(lines: string): Command {
  const [head, ...rest] = lines.split('\n'), m = /^- (\w+)(?:: (.+)|(:))?$/.exec(head!);
  const value = (t: string): string | number => { try { const v = JSON.parse(t) as unknown; if (typeof v === 'string' || typeof v === 'number') return v; } catch { /* said below */ } throw new Error('it holds a statement onecrew cannot repeat'); };
  if (!m || (rest.length > 0) !== (m[3] === ':')) throw new Error('it holds a statement onecrew cannot repeat');
  if (!rest.length) return m[2] === undefined ? [m[1]!] : [m[1]!, value(m[2])];
  const fields: Record<string, string | number | Record<string, string | number>> = {};
  let inner: Record<string, string | number> | undefined;
  for (const l of rest) {
    const f = /^( {4}| {6})(\w+):(?: (.+))?$/.exec(l);
    if (!f || (f[1]!.length === 6 && !inner)) throw new Error('it holds a statement onecrew cannot repeat');
    if (f[1]!.length === 6) inner![f[2]!] = value(f[3] ?? ''); else if (f[3] === undefined) { inner = {}; fields[f[2]!] = inner; } else { inner = undefined; fields[f[2]!] = value(f[3]); }
  }
  return [m[1]!, fields];
}
export const flow = (app: string, lines: readonly string[]): string => [`appId: ${app}`, '---', ...lines, ''].join('\n');

const one = { type: 'string' }, element = { text: { ...one, description: 'Its whole text, as `screen` shows it' }, id: { ...one, description: 'Its id, when it has no text' }, index: { type: 'integer', minimum: 0, description: 'Which one, when several match' } };
const tool = (name: string, description: string, properties: object = {}, required: string[] = [], looks = false): Tool => ({ name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required }, ...(looks ? { annotations: { readOnlyHint: true } } : {}) });
const TOOLS: Tool[] = [
  tool('screen', 'What is on the screen: its elements with their texts, ids and places. Look here before every action.', {}, [], true),
  tool('look', 'A picture of the screen.', {}, [], true),
  tool('tap', 'Taps an element.', { ...element, long: { type: 'boolean', description: 'Holds it' }, twice: { type: 'boolean' } }),
  tool('type', 'Types into the field that has the focus. A test account\'s name is replaced by its value.', { text: one }, ['text']),
  tool('clear', 'Deletes characters from the field that has the focus.', { characters: { type: 'integer', minimum: 1, maximum: 200 } }, ['characters']),
  tool('press', 'Presses a key.', { key: { enum: ['Back', 'Enter', 'Home', 'Hide keyboard'] } }, ['key']),
  tool('scroll_to', 'Scrolls until an element shows.', { text: element.text, id: element.id, direction: { enum: ['DOWN', 'UP', 'LEFT', 'RIGHT'] } }),
  tool('swipe', 'Swipes over the screen.', { direction: { enum: ['LEFT', 'RIGHT', 'UP', 'DOWN'] } }, ['direction']),
  tool('open_link', 'Opens a link of the app itself, such as shop://cart.', { link: one }, ['link']),
  tool('reopen', 'Closes the app and opens it again, with its data kept.'),
];
const percent = { type: 'integer', minimum: 0, maximum: 100 };
/** For what is drawn; the run lets them through only where that is so. */
const POINTS: Tool[] = [
  tool('tap_point', 'Taps a place, in percent of the screen from the left and from the top.', { x: percent, y: percent }, ['x', 'y']),
  tool('swipe_points', 'Swipes from one place to another, in percent of the screen.', { from_x: percent, from_y: percent, to_x: percent, to_y: percent }, ['from_x', 'from_y', 'to_x', 'to_y']),
];

/** Maestro reads a text as a pattern, so what a person sees is written as itself. */
const exactly = (t: string): string => t.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
/** Text of the app or the agent never becomes a script of Maestro's. */
const plain = (t: unknown): string => { const s = String(t ?? ''); if (s.includes('${')) throw new Error('${ is not typed: Maestro would read it as code'); return s; };
/** A link opens this app or an address the settings name, and nothing else on the phone. */
export function linkIn(ready: Pick<Ready, 'origins'>, link: string): string {
  const m = /^([a-z][\w+.-]*):/i.exec(link);
  if (!m || /["\s]/.test(link) || !URL.canParse(link)) throw new Error(`'${link}' is not a link, such as shop://cart`);
  if (/^https?$/i.test(m[1]!)) { if (!ready.origins.includes(new URL(link).origin)) throw new Error(`${new URL(link).origin} is not one of the addresses this test may open (${ready.origins.join(', ') || 'none is named'})`); } else if (/^(file|content|intent|javascript|data|tel|sms|mailto|market|itms.*|package|prefs|app-settings)$/i.test(m[1]!)) throw new Error(`a test does not open ${m[1]}: links`);
  return link;
}

function target(a: Record<string, unknown>): Record<string, string | number> {
  if ((a.text === undefined) === (a.id === undefined)) throw new Error('name the element by its text or by its id');
  return { ...(a.text !== undefined ? { text: exactly(plain(a.text)) } : { id: exactly(plain(a.id)) }), ...(a.index !== undefined ? { index: Number(a.index) } : {}) };
}
/** What an action is in Maestro's words. */
export function commandsOf(name: string, a: Record<string, unknown>, ready: Pick<Ready, 'origins' | 'secrets'>, app: string): Command[] {
  switch (name) {
    case 'tap': return [[a.long ? 'longPressOn' : a.twice ? 'doubleTapOn' : 'tapOn', target(a)]];
    // The value itself travels beside the command, and never in it.
    case 'type': return [['inputText', Object.keys(ready.secrets).reduce((t, n) => t.split(n).join(`\${${n}}`), plain(a.text))]];
    case 'clear': return [['eraseText', Number(a.characters)]];
    case 'press': return [a.key === 'Hide keyboard' ? ['hideKeyboard'] : a.key === 'Back' ? ['back'] : ['pressKey', String(a.key)]];
    case 'scroll_to': return [['scrollUntilVisible', { element: target({ text: a.text, id: a.id }), direction: String(a.direction ?? 'DOWN') }]];
    case 'swipe': return [['swipe', { direction: String(a.direction) }]];
    case 'open_link': return [['openLink', linkIn(ready, plain(a.link))]];
    case 'reopen': return [['launchApp', { appId: app }]];
    case 'tap_point': return [['tapOn', { point: `${Number(a.x)}%,${Number(a.y)}%` }]];
    case 'swipe_points': return [['swipe', { start: `${Number(a.from_x)}%,${Number(a.from_y)}%`, end: `${Number(a.to_x)}%,${Number(a.to_y)}%` }]];
    default: throw new Error(`there is no action ${name}`);
  }
}

/** Whatever carries out the commands on the phone and reads its screen. */
export interface Fingers { act: (commands: Command[]) => Promise<ToolResult>; read: () => Promise<{ said: string; texts: string[] }>; close: () => void }

const WORDS = ['txt', 'a11y', 'hint', 'val', 'text'];
function textsIn(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(textsIn);
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => (typeof x === 'string' ? (WORDS.includes(k) ? [x] : []) : textsIn(x)));
}

/** Maestro, through the MCP server its command line tool has. */
export async function maestro(phone: Phone, app: string, secrets: Record<string, string>, o: { cwd: string; env: NodeJS.ProcessEnv }): Promise<Fingers> {
  // It adds every variable of the environment that starts with MAESTRO_ to a flow, so it gets none it does not need.
  const env = { ...Object.fromEntries(Object.entries(o.env).filter(([k]) => !k.startsWith('MAESTRO_'))), MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };
  const file = maestroFile(o.env)!, serve = ['mcp', '--no-viewer'];
  // On Windows it is a batch file, which only the command prompt runs.
  const windows = process.platform === 'win32';
  const mcp = await McpClient.start(windows ? o.env.ComSpec ?? 'cmd.exe' : file, windows ? ['/d', '/c', file, ...serve] : serve, { cwd: o.cwd, env });
  const device_id = phone.id;
  return {
    act: async (commands) => {
      const r = await mcp.call('run', { device_id, yaml: flow(app, commands.flatMap(flowLines)), env: secrets }, 3 * 60_000);
      if (!r.isError) return said('Done.');
      // Its answer repeats the environment of the flow, with the values of the test accounts, so only its reason is passed on.
      let why = textOf(r);
      try { const j = JSON.parse(why) as { error?: string; message?: string }; why = j.error ?? j.message ?? 'it did not work'; } catch { /* plain words */ }
      return said(why, true);
    },
    read: async () => {
      const r = await mcp.call('inspect_screen', { device_id }), t = textOf(r);
      if (r.isError) throw new Error(t);
      let elements: unknown;
      try { elements = (JSON.parse(t) as { elements?: unknown }).elements; } catch { throw new Error('Maestro did not say what is on the screen'); }
      return { said: t, texts: textsIn(elements) };
    },
    close: () => mcp.close(),
  };
}

export interface MobileOptions { phone: Phone; app: string; ready: Ready; case: Case; runDir: string; env: NodeJS.ProcessEnv }

export async function openMobile(o: MobileOptions): Promise<Driver> {
  const { phone, ready } = o, dir = join(o.runDir, o.case.id), film = new Film(o.runDir, o.case.id);
  const recording = phone.record?.(liveVideo(o.runDir, o.case.id)), video = join(dir, 'video.mp4');
  let live = true, code: string[] = [];
  // Pictures as fast as the phone gives them, a few a second; one a second for a browser that cannot play its video.
  const watch = (async () => { while (live) { try { film.add(await phone.picture()); } catch { await new Promise((r) => setTimeout(r, 500)); } for (let i = recording?.watched() ? 10 : 1; live && i > 0; i--) await new Promise((r) => setTimeout(r, 100)); } })();
  // The recorder's own video is smoother and needs no ffmpeg; the pictures become one where it has none.
  const end = async (): Promise<string | undefined> => { live = false; const whole = await recording?.end(video); await watch; return whole ? film.drop() : film.end(video); };
  let notes: string[], fingers: Fingers;
  try {
    notes = await phone.open(o.case.start === '/' ? undefined : linkIn(ready, o.case.start));
    fingers = phone.fingers?.(ready.secrets) ?? await maestro(phone, o.app, ready.secrets, { cwd: dir, env: o.env });
  } catch (e) { await end(); throw e; }
  return {
    tools: [...TOOLS.filter((t) => t.name !== 'press' || phone.platform === 'android'), ...(phone.platform === 'ios' ? [{ ...TOOLS.find((t) => t.name === 'press')!, inputSchema: { type: 'object', additionalProperties: false, properties: { key: { enum: ['Enter', 'Home', 'Hide keyboard'] } }, required: ['key'] } }] : []), ...POINTS],
    call: async (name, args) => {
      code = [];
      if (name === 'screen') return said((await fingers.read()).said);
      if (name === 'look') { const b = await phone.picture(); return { content: [{ type: 'image', data: b.toString('base64'), mimeType: b[0] === 0xff ? 'image/jpeg' : 'image/png' }] }; }
      const commands = commandsOf(name, args, ready, o.app), r = await fingers.act(commands);
      if (!r.isError) code = commands.flatMap(flowLines);
      return r;
    },
    code: () => code.splice(0),
    play: async (statement) => {
      const command = commandIn(statement), words = typeof command[1] === 'object' && /^(\[\\s\\S\]\*)(.*)\1$/s.exec(String(command[1].text ?? ''))?.[2]?.replace(/\\(.)/g, '$1');
      if (command[0] !== 'assertVisible' && command[0] !== 'assertNotVisible') { const r = await fingers.act([command]); if (r.isError) throw new Error(textOf(r)); return; }
      if (!words) throw new Error('it holds a statement onecrew cannot repeat');
      for (const until = Date.now() + 8000; ;) {
        if ((await fingers.read()).texts.some((t) => t.includes(words)) === (command[0] === 'assertVisible')) return;
        if (Date.now() > until) throw new Error(`the screen ${command[0] === 'assertVisible' ? 'does not show' : 'still shows'} "${words}"`);
        await new Promise((r) => setTimeout(r, 300));
      }
    },
    proof: (words, gone) => flowLines([gone ? 'assertNotVisible' : 'assertVisible', { text: `[\\s\\S]*${exactly(words)}[\\s\\S]*` }]).join('\n'),
    capture: async (base) => {
      const b = await phone.picture();
      writeFileSync(`${base}.${b[0] === 0xff ? 'jpg' : 'png'}`, b);
      const screen = (await fingers.read()).said;
      writeFileSync(`${base}.json`, screen);
      return screen;
    },
    check: async (c) => {
      if (c.kind === 'url' || c.kind === 'title') return { met: false, saw: `an app has no ${c.kind === 'url' ? 'address' : 'title'}` };
      const has = (await fingers.read()).texts.some((t) => t.includes(c.value));
      return { met: c.kind === 'text' ? has : !has, saw: has ? 'the screen shows it' : 'the screen does not show it' };
    },
    close: async () => {
      const none = await end();
      if (phone.log) writeFileSync(join(dir, 'app.log'), await phone.log().catch((e: Error) => `no log: ${e.message}`));
      fingers.close();
      scrub(dir, ready.secrets);
      return [...notes, ...(none ? [none] : [])];
    },
  };
}
