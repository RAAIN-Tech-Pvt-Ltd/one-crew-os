// The first look at public feedback: secrets and spam go to a person, likely duplicates point at the earlier issue.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groups, likeness, spamReasons, triage, type OpenIssue } from '../src/core/feedback-triage.ts';
import { run } from '../scripts/release/triage-feedback.mjs';
import { answered } from '../scripts/release/prepare.mjs';

const issue = (number: number, title: string, description: string, o: { labels?: string[]; area?: string; contact?: string } = {}): OpenIssue => ({
  number, title, labels: (o.labels ?? ['bug', 'feedback']).map((name) => ({ name })),
  body: `### What happened, and what you expected\n\n${description}\n\n### Area\n\n${o.area ?? 'Local web'}\n\n### Contact (optional)\n\n${o.contact ?? '_No response_'}\n\n### Consent\n\n- [x] I agree`,
});

test('ordinary feedback passes, and an advertisement is held with its reason', () => {
  assert.deepEqual(spamReasons('The Inbox page is blank on macOS', 'I open the Inbox in the local web and nothing shows. See https://example.com/a.png'), []);
  assert.deepEqual(spamReasons('Best SEO services', 'Cheap backlinks for your site'), ['words of an advertisement']);
  assert.match(spamReasons('x', 'https://a.test https://b.test https://c.test https://d.test').join(), /4 links.*nothing but a link/);
  assert.deepEqual(spamReasons('hello', 'win '.repeat(20)), ['one word over and over']);
});

test('a likely duplicate points at the earliest issue like it; a different one does not', () => {
  const first = issue(10, 'Inbox page stays blank', 'The inbox page stays blank after signing in on Windows, the browser console shows a sort error');
  const again = issue(14, 'Inbox stays blank', 'The inbox page stays blank after signing in on Windows and the console shows a sort error');
  const other = issue(15, 'Notes lose their colour', 'Exporting notes to markdown drops the colour of each heading');
  assert.ok(likeness('one two', 'one two') === 0, 'too few words to say');
  const d = triage([again, other, first]);
  assert.deepEqual(d.map((x) => [x.issue, x.add]), [[10, ['triaged']], [14, ['triaged', 'possible-duplicate']], [15, ['triaged']]]);
  assert.match(d[1]!.comment!, /#10/);
});

test('a leaked key is called out without repeating it, and looked-at issues are left alone', () => {
  const key = ['sk', 'abcdefghijklmnopqrstuvwx1234'].join('-');
  const [d] = triage([issue(3, 'Crash', `It crashed with ${key}`)]);
  assert.deepEqual(d!.add, ['triaged', 'needs-review']);
  assert.match(d!.comment!, /contains an API key/);
  assert.ok(!d!.comment!.includes(key));
  assert.deepEqual(triage([issue(4, 'Crash', 'It crashed on start', { labels: ['feedback', 'triaged'] }), issue(5, 'Not feedback', 'text', { labels: ['bug'] })]), []);
  assert.deepEqual(triage([issue(6, 'Crash', 'It crashed on start', { contact: 'ann@example.com' })])[0]!.add, ['triaged'], 'an address in the contact field is allowed');
});

test('the script changes nothing without --apply, comments before it labels, and never closes', () => {
  const issues = [issue(1, 'Inbox page stays blank', 'The inbox page stays blank after signing in on Windows, console shows sort error'), issue(2, 'Inbox page stays blank', 'The inbox page stays blank after signing in on Windows, console shows sort error', { area: 'Other' })];
  const calls: string[][] = [];
  const call = (args: string[]): string => { calls.push(args); return JSON.stringify(args.some((a) => a.includes('issues?')) ? issues : {}); };
  const dry = run('acme/app', { call });
  assert.equal(calls.length, 1);
  assert.match(dry.join('\n'), /#2: triaged, possible-duplicate[^]*Local web: 1 open \(#1\)[^]*dry run/);
  calls.length = 0;
  run('acme/app', { apply: true, call });
  assert.deepEqual(calls.slice(1).map((c) => c[3]!.replace('repos/acme/app/issues/', '')), ['1/labels', '2/comments', '2/labels']);
  assert.ok(calls.every((c) => !c.join(' ').includes('PATCH')), 'an issue is never edited or closed');
  assert.deepEqual(groups([issue(9, 'a', 'b', { area: 'Nonsense' })]), [{ area: 'Other', count: 1, issues: [9] }]);
});

test("a commit's Public-Issue trailers are the issues its release answers", () => {
  assert.deepEqual(answered('ann\x1ffix: blank inbox\n\nPublic-Issue: #12\nPublic-Issue: 7\x1ebob\x1fdocs\n\nPublic-Issue: 12\nsee Public-Issue: 99'), [7, 12]);
});
