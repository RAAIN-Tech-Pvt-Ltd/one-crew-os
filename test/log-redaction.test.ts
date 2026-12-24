import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { describeFailure } from '../src/core/agentops/failures.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { Supervisor } from '../src/core/daemon/supervisor.ts';
import { appendAudit, auditFile, verifyAudit } from '../src/core/hub/audit.ts';
import { workspacePaths } from '../src/core/paths.ts';

// A planted secret (#267): on a shared server one person's logs may be read by an administrator or end up in a
// backup, so nothing onecrew writes may carry a credential it was handed. The token is built at run time, so this
// file itself never holds one for a secret scanner to find.
const TOKEN = ['ghp', 'Pl4nt3dS3cr3tF0rTh3L0gT3st0000000000'].join('_');
const PASSWORD = ['password', 'hunter2-planted-secret'].join('=');

/** Every file under `dir`, with its text. */
function everyFile(dir: string): { file: string; text: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? everyFile(p) : [{ file: p, text: readFileSync(p, 'utf8') }];
  });
}

async function exited(sup: Supervisor, name: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await sup.status()).entries.find((e) => e.name === name)?.state !== 'running') return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('a planted secret reaches none of the files onecrew writes', async () => {
  const base = mkdtempSync(join(tmpdir(), 'onecrew-redact-'));
  const root = join(base, 'repo');
  const home = join(base, 'home');
  mkdirSync(join(root, 'site'), { recursive: true });
  const paths = workspacePaths(root, home);
  mkdirSync(paths.dir, { recursive: true });
  // A project started with a token on its command line, as a careless start script might.
  const command = `node -e "process.exit(0)" -- --token ${TOKEN} --${PASSWORD}`;
  writeFileSync(paths.config, JSON.stringify({ extraProjects: [{ name: 'site', dir: join(root, 'site'), kind: 'scripts', command }] }));
  const sup = new Supervisor(root, paths, () => {});
  try {
    await sup.start({ project: 'site', extra: [], env: { ...process.env, GITHUB_TOKEN: TOKEN } });
    await exited(sup, 'site');
    // A start that failed with the secret in what it printed.
    sup.startFailed({ project: 'site', lines: [`fatal: could not read from remote: ${TOKEN}`, PASSWORD] });

    // An agent conversation where someone pasted a token.
    new PaneStore(root, home).say('s1', [`here is my key ${TOKEN}`, `and ${PASSWORD}`]);

    // A hub audit entry whose detail carries one: the trail is append-only, so a secret there could never be removed.
    appendAudit(auditFile(home), { who: 'ann', what: 'hub setting', scope: 'company', outcome: 'ok', from: `10.0.0.5 ${TOKEN}`, detail: `sign-in app changed with ${TOKEN} and ${PASSWORD}` });
    assert.equal(verifyAudit(auditFile(home)).ok, true, 'the trail still checks after redaction');

    // A failure report, which is shown to people and kept in the history.
    assert.doesNotMatch(describeFailure({ text: `git push failed: remote: invalid token ${TOKEN}` }).output, new RegExp(TOKEN));
  } finally {
    await sup.stop(['site']).catch(() => {});
  }

  try {
    // The settings file holds the command as the person wrote it; it is their own input, not something onecrew logged.
    const files = [...everyFile(home), ...everyFile(join(root, '.onecrew'))].filter((f) => f.file !== paths.config);
    assert.ok(files.length >= 3, `onecrew wrote files to check (${files.length})`);
    assert.ok(files.some((f) => f.text.includes('[redacted]')), 'the secret was found and replaced, not just absent');
    const leaks = files.filter((f) => f.text.includes(TOKEN) || f.text.includes('hunter2-planted-secret')).map((f) => f.file.slice(base.length));
    assert.deepEqual(leaks, [], `files holding the planted secret: ${leaks.join(', ')}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
