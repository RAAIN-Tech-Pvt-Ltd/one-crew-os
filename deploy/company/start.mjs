#!/usr/bin/env node
// Starts the version of OneCrew OS this server is on: the one in the image, or a newer one that an owner installed from
// the web page. A new version is on trial until the server answers. If it ends before that, or does not answer in time,
// the version before it is started again and the reason is kept for the page.
//
// It is also the container's `onecrew` command, so a terminal runs the same version as the server.
// Plain JavaScript that depends on nothing: it is the one part an update cannot replace. The files it reads are
// described in src/core/update/server-version.ts.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const IMAGE = process.env.ONECREW_IMAGE_DIR ?? '/app';
const DIR = process.env.ONECREW_APP_DIR ?? '/data/app';
const PATIENCE = Number(process.env.ONECREW_TRIAL_MS ?? 120_000);
const START_AGAIN = 75;
const FILE = join(DIR, 'current.json');
const image = JSON.parse(readFileSync(join(IMAGE, 'package.json'), 'utf8')).version;

const read = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return undefined; } };
const write = (c) => { writeFileSync(`${FILE}.tmp`, JSON.stringify(c, null, 2)); renameSync(`${FILE}.tmp`, FILE); };
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

/** The entry of the chosen version. An image rebuilt with a newer version wins over what was chosen on the older one. */
function chosen() {
  const c = read(), own = join(IMAGE, 'bin', 'onecrew.js');
  if (!c || c.version === image || (c.image !== image && newer(image, c.version))) return own;
  const at = join(DIR, 'versions', c.version, 'bin', 'onecrew.js');
  return existsSync(at) ? at : own;
}

async function serve(args) {
  let child, ending = false;
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { ending = true; child?.kill(s); });
  const old = read();
  if (old && old.image !== image && newer(image, old.version)) rmSync(FILE, { force: true });
  for (;;) {
    const end = await new Promise((done) => {
      child = spawn(process.execPath, [chosen(), ...args], { stdio: 'inherit' });
      let late = '';
      const limit = read()?.trial ? setTimeout(() => { if (read()?.trial) { late = 'it did not answer in time'; child.kill('SIGKILL'); } }, PATIENCE) : undefined;
      child.once('error', (e) => { clearTimeout(limit); done({ code: 1, why: e.message }); });
      child.once('exit', (code, signal) => { clearTimeout(limit); done({ code: code ?? 1, why: late || `it ended with ${signal ?? `code ${code}`}` }); });
    });
    if (ending) process.exit(end.code);
    if (end.code === START_AGAIN) continue;
    const c = read();
    if (!c?.trial) process.exit(end.code);
    console.error(`${c.version} did not start: ${end.why}. Going back to ${c.previous}.`);
    write({ version: c.previous, image, previous: c.previous, failed: { version: c.version, why: end.why } });
  }
}

const args = process.argv.slice(2);
if (args[0] === 'host' && args[1] === 'serve') await serve(args);
else {
  process.argv[1] = chosen();
  await import(pathToFileURL(process.argv[1]).href);
}
