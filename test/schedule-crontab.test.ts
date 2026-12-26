// Scheduled jobs on a computer with cron: the person's own entries are kept, whatever cron says.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { applyInstall, applyUninstall, installed, planInstall } from '../src/core/schedule/install.ts';

const OWN = '0 3 * * * /usr/local/bin/back-up-the-photos\n';

test('installing the schedule keeps the crontab a person has, and changes nothing when it cannot be read', { skip: process.platform === 'win32' }, () => {
  const bin = mkdtempSync(join(tmpdir(), 'cron-')), table = join(bin, 'table'), refuses = join(bin, 'refuses'), path = process.env.PATH;
  const cron = join(bin, 'crontab');
  writeFileSync(cron, `#!/bin/sh\nif [ "$1" = "-l" ]; then\n  if [ -f "${refuses}" ]; then echo "crontab: temporary failure" >&2; exit 1; fi\n  if [ -f "${table}" ]; then cat "${table}"; else echo "no crontab for me" >&2; exit 1; fi\nelse cat > "${table}"; fi\n`);
  chmodSync(cron, 0o755);
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    const p = planInstall({ root: '/r/50% off', node: '/usr/bin/node', entry: '/opt/onecrew.js', stateDir: '/s', platform: 'linux', systemdUser: false });
    assert.ok(p.cronLine!.includes('50\\% off'), 'cron reads a bare percent sign as a new line');
    writeFileSync(refuses, '');
    writeFileSync(table, OWN);
    assert.throws(() => applyInstall(p), /could not be read, so nothing was changed: crontab: temporary failure/);
    assert.throws(() => applyUninstall(p), /nothing was changed/);
    assert.equal(readFileSync(table, 'utf8'), OWN, 'not written over');
    rmSync(refuses);
    applyInstall(p); applyInstall(p);
    assert.equal(readFileSync(table, 'utf8'), `${OWN}${p.cronLine}\n`, 'added once, after what was there');
    assert.equal(installed(p), true);
    applyUninstall(p);
    assert.equal(readFileSync(table, 'utf8'), OWN);
    rmSync(table);
    applyInstall(p);
    assert.equal(readFileSync(table, 'utf8'), `${p.cronLine}\n`, 'a person with no crontab gets one');
    rmSync(cron);
    process.env.PATH = bin;
    assert.throws(() => applyInstall(p), /neither systemd for your account nor cron.*onecrew schedule serve/);
    assert.equal(installed(p), false);
    assert.equal(existsSync(table), true);
  } finally { process.env.PATH = path; rmSync(bin, { recursive: true, force: true }); }
});
