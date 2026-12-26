// What a person reads when GitHub says no: the reason and what to do, never the tool's own help text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refused } from '../src/core/git/refused.ts';

test('what GitHub refuses is said as a reason and a next step, and a missing thing can still be told apart', () => {
  const say = (t: string): string => refused('GET repos/acme/shop/pulls', t).message;
  assert.match(say('To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable'), /^GitHub is not connected\. Sign in .*Settings, Connections\.$/);
  assert.match(say('gh: Bad credentials (HTTP 401)'), /no longer valid \(HTTP 401\)/);
  assert.match(say('gh: API rate limit exceeded for user (HTTP 403)'), /used up \(HTTP 403\)/);
  assert.match(say('gh: Not Found (HTTP 404)'), /^GitHub has no repos\/acme\/shop\/pulls, .*HTTP 404: Not Found/);
  assert.match(say('error connecting to api.github.com'), /could not be reached/);
  assert.match(say('spawn gh ENOENT'), /is not installed/);
  assert.equal(say('gh: Validation Failed (HTTP 422)\n{"errors":[]}'), 'GitHub refused GET repos/acme/shop/pulls: Validation Failed (HTTP 422)');
});
