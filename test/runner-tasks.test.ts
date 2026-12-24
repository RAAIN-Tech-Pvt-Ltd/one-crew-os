// A runner that ignores the task option would start its whole project when asked what tasks it has.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answersTasks } from '../src/core/contract.ts';

test('only a runner that reads the task option is asked for its tasks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-runner-'));
  const says = (name: string, text: string): boolean => { writeFileSync(join(dir, name), text); return answersTasks(join(dir, name)); };
  try {
    assert.equal(says('dev-run.ps1', '# serve\nnpm run site\nexit $LASTEXITCODE\n'), false);
    assert.equal(says('dev-run.ps1', 'param([switch]$Inside, [string]$Task = "")\n'), true);
    assert.equal(says('dev-run.ps1', '& ./tools/run.ps1 @args\n'), true);
    assert.equal(says('dev-run.sh', '#!/bin/sh\nnode main.ts\n'), false);
    assert.equal(says('dev-run.sh', 'case "$1" in --task) echo test ;; esac\n'), true);
    assert.equal(says('dev-run.sh', 'exec ./tools/run.sh "$@"\n'), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
