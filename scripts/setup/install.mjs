// The step-by-step installer the one-line install runs after it clones the product: checks this computer, installs the
// `onecrew` command and its Windows Terminal profile, asks which project to set up, runs `onecrew setup` there and opens
// the workspace terminal.
//
//   node scripts/setup/install.mjs [--folder <project>] [--yes] [--no-link] [--no-open]
//
// Plain JavaScript on purpose: an old Node.js must be able to run far enough to say it is too old.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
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
const TOTAL = 5;

const say = (text) => console.log(text);
const step = (n, title) => say(`\n=== Step ${n} of ${TOTAL}: ${title} ===`);
// One question per readline, closed at once, so a program started afterwards gets the keyboard to itself.
const ask = (question) => (yes ? Promise.resolve('') : new Promise((done) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question(question, (a) => { rl.close(); done(a.trim()); });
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

async function chooseFolder() {
  const given = value('--folder');
  if (given) {
    if (!isFolder(resolve(given))) stop(`There is no folder at ${resolve(given)}.`);
    return resolve(given);
  }
  if (yes) stop('--yes needs --folder <project>.');
  say('onecrew sets up one project at a time: your code repository, or the folder that holds your projects.');
  for (let tries = 0; tries < 3; tries++) {
    const typed = (await ask(win ? 'Paste the folder path, or press Enter to choose it in a window: ' : 'Type the folder path: ')).replace(/^"|"$/g, '');
    const folder = typed || browse();
    if (folder && isFolder(resolve(folder))) return resolve(folder);
    say(folder ? `There is no folder at ${resolve(folder)}.` : 'No folder chosen.');
  }
  return stop('No folder chosen, so nothing was set up.');
}

say('OneCrew OS setup. Five steps. Press Enter to accept a suggestion; close the window to stop.');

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
  // The terminal tab shows the product's logo, not PowerShell's.
  if (win && crew(['terminal-profile']) !== 0) say('  The Windows Terminal profile was not added; onecrew terminal-profile tries again.');
}

step(3, 'Choose your project');
const folder = await chooseFolder();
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
