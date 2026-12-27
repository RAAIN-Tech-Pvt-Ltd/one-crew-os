// The step-by-step installer the one-line install runs after it clones the product: checks this computer, installs the
// `onecrew` command and its Windows Terminal profile, then finishes, connects to a company server, or sets up a project
// and opens its workspace terminal, whichever the person chooses.
//
//   node scripts/setup/install.mjs [--folder <project>] [--server https://<address>] [--yes] [--no-link] [--no-open]
//
// Without --folder no project is touched. --server, or ONECREW_SERVER, connects to a company server without asking;
// --yes alone installs and finishes.
//
// Plain JavaScript on purpose: an old Node.js must be able to run far enough to say it is too old.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const CREW = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(CREW, 'bin', 'onecrew.js');
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const value = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const yes = has('--yes');
const win = process.platform === 'win32';
// Two more steps follow when a project is chosen.
let total = value('--folder') ? 5 : 3;

const say = (text) => console.log(text);
const step = (n, title) => say(`\n=== Step ${n} of ${total}: ${title} ===`);
// One question per readline, closed at once, so a program started afterwards gets the keyboard to itself.
const ask = (question) => (yes ? Promise.resolve('') : new Promise((done) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question(question, (a) => { done(a.trim()); rl.close(); });
  // No keyboard to answer with: the suggestion is taken.
  rl.on('close', () => done(''));
}));
const agreed = async (question) => !/^n/i.test(await ask(`${question} [Y/n] `));

function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

const crew = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, stdio: 'inherit' }).status;

/** The operating system's folder window; empty when it is cancelled or there is none. */
function browse() {
  if (!win) return '';
  const script = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choose the project folder to set up'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }";
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

const isFolder = (path) => existsSync(path) && statSync(path).isDirectory();

const isAddress = (text) => /^https?:\/\//i.test(text);

/** What to do after installing: `server` to connect to, `folder` to set up, or neither. */
async function chooseNext() {
  const flagged = value('--folder');
  if (flagged) {
    if (!isFolder(resolve(flagged))) stop(`There is no folder at ${resolve(flagged)}.`);
    return { folder: resolve(flagged) };
  }
  const given = value('--server') ?? process.env.ONECREW_SERVER;
  if (given) return { server: serverAddress(given) };
  if (yes) return {};
  const { ServerConnection } = await import('../../src/core/host/relay.ts');
  const { dataHome } = await import('../../src/core/paths.ts');
  const now = new ServerConnection(dataHome()).view();
  if (now.address) say(`  This computer is connected to ${now.address}${now.signedIn ? '.' : `, but the sign-in ended: onecrew host connect ${now.address}`}`);
  say('  onecrew is installed for every folder. Nothing has to be set up now:');
  say('    Enter               finish here');
  say(`    https://<address>   connect to ${now.address ? 'another company server' : "your company's OneCrew server, if it has one"}`);
  say(`    a folder path       set up that project${win ? ' (b to choose it in a window)' : ''}`);
  for (;;) {
    let typed = (await ask('  Your choice [finish]: ')).replace(/^"|"$/g, '');
    if (win && /^b$/i.test(typed)) typed = browse();
    if (!typed) return {};
    if (isAddress(typed)) return { server: serverAddress(typed) };
    if (isFolder(resolve(typed))) return { folder: resolve(typed) };
    say(`  There is no folder at ${resolve(typed)}.`);
  }
}

function serverAddress(text) {
  if (!/^https:\/\/[^\s/]+/i.test(text)) stop(`${text} is not a server address: it starts with https://. onecrew is installed. Connect with: onecrew host connect https://<address>`);
  return text;
}

/** The end of an install that set no project up. */
function finish() {
  say('\nInstalled. In a new terminal, in any folder: onecrew opens it, onecrew setup sets it up, onecrew look only shows what is there.');
  say('Connect to a company server any time: onecrew host connect https://<address>');
  process.exit(0);
}

say('OneCrew OS setup. Press Enter to accept a suggestion; close the window to stop.');

step(1, 'Check this computer');
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) stop(`Node.js 24 or newer is needed; this is ${process.version}. Install it from https://nodejs.org and run this again.`);
say(`  Node.js ${process.version}`);
try {
  say(`  ${execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()}`);
} catch {
  stop('git is needed. Install it from https://git-scm.com and run this again.');
}

step(2, 'Install the onecrew command');
// --no-link means this computer is left as it is, so nothing is installed.
if (has('--no-link')) say(`  skipped (--no-link). Run onecrew with: node "${CLI}"`);
else {
  // Loaded here, not at the top: this Node.js is known to be new enough by now.
  const { INSTALL, installLine } = await import('../../src/core/product-packages.ts');
  say(`  ${installLine(CREW)} (${INSTALL}):`);
  if (spawnSync(INSTALL, { cwd: CREW, stdio: 'inherit', shell: true }).status !== 0) stop('npm install failed; nothing else was changed. Run this again once npm works.');
  const linked = spawnSync('npm link', { cwd: CREW, stdio: 'inherit', shell: true }).status === 0;
  say(linked ? '  done: `onecrew` works in any new terminal.' : `  npm link failed. Setup continues; use: node "${CLI}"`);
  // The terminal tab shows the product's logo, not PowerShell's. It starts at home, where onecrew asks which folder to
  // open, and not in the folder this install happened to run from.
  if (win && crew(['terminal-profile'], homedir()) !== 0) say('  The Windows Terminal profile was not added; onecrew terminal-profile tries again.');
}

step(3, 'Connect, set up a project, or finish');
const { server, folder } = await chooseNext();
if (server) {
  say(`  Connecting to ${server}. Your company is set up there, so nothing is asked about it here.`);
  if (crew(['host', 'connect', server]) !== 0) stop(`Not connected, but onecrew is installed. Try again: onecrew host connect ${server}`);
  say("  Your company's pages from here: onecrew host show");
}
if (!folder) finish();
total = 5;
say(`  ${folder}\n`);
// Something true about their own repository before a single question about setting it up. It writes nothing.
crew(['look'], folder);

step(4, 'Set up the project');
if (!(await agreed('  Set this project up now?'))) {
  say(`\nInstalled. onecrew look shows the same again in any repository, and onecrew setup sets one up.`);
  process.exit(0);
}
say('  The questions below are about this project. Nothing is saved until you confirm at the end.');
if (crew(['setup', ...(yes ? ['--yes'] : [])], folder) !== 0) stop('Setup was not saved. Run this again whenever you like.');

step(5, 'Open the workspace');
if (await agreed(`  Add a double-click launcher for this project's screen into ${folder}?`)) crew(['deck', 'shortcut'], folder);
if (has('--no-open') || !process.stdin.isTTY) {
  say(`\nSet up. Open the workspace any time: run onecrew in ${folder}\nTry it on another repository, with nothing to set up: onecrew look`);
} else {
  say('\nOpening the workspace terminal. Type help for every command, quit to leave.\n');
  crew([], folder);
}
