// Capability feedback: parsed from issue forms, refused when unsafe, counted against thresholds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregate, feedbackCommand, parseReport, refusals, type Issue, type Report } from '../src/core/feedback.ts';

const body = (o: Partial<Record<string, string>> = {}): string => {
  const f = { capability: 'start a project', result: 'Works', 'operating system': 'Windows 11', 'onecrew version': '0.9.0', message: 'fine', contact: '', consent: '- [x] I agree this report may be published', ...o };
  return Object.entries(f).map(([k, v]) => `### ${k[0]!.toUpperCase()}${k.slice(1)}\n\n${v || '_No response_'}`).join('\n\n');
};
const issue = (n: number, user: string, at: string, o: Partial<Record<string, string>> = {}): Issue => ({ number: n, user: { login: user }, created_at: at, body: body(o), labels: [{ name: 'capability-feedback' }] });
const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T10:00:00Z`;

test('a form submission becomes a report; no consent, no os, or a secret refuses it', () => {
  const ok = parseReport(issue(1, 'ann', day(1)));
  assert.ok(ok.ok && ok.report.verdict === 'works' && ok.report.os === 'Windows 11' && ok.report.version === '0.9.0');
  const broken = parseReport(issue(2, 'bob', day(2), { result: 'Does not work' }));
  assert.ok(broken.ok && broken.report.verdict === 'broken');
  const noConsent = parseReport(issue(3, 'cy', day(3), { consent: '- [ ] I agree' }));
  assert.ok(!noConsent.ok && noConsent.problems.includes('no consent to publish'));
  const secret = parseReport(issue(4, 'di', day(4), { message: 'my key is sk-abcdefghijklmnopqrstuvwxyz1234' }));
  assert.ok(!secret.ok && secret.problems.some((p) => /API key/.test(p)));
  const mail = parseReport(issue(5, 'ed', day(5), { message: 'write to ed@example.com' }));
  assert.ok(!mail.ok && mail.problems.some((p) => /email/.test(p)));
  const contactOnly = parseReport(issue(6, 'fi', day(6), { contact: 'fi@example.com' }));
  assert.ok(contactOnly.ok, 'an email in the contact field is allowed');
  assert.deepEqual(refusals(['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')), ['contains a private key']); // built at run time so no key-shaped text sits in the file
});

const r = (reporter: string, verdict: Report['verdict'], at: number, os = 'Windows 11'): Report => ({ issue: at, reporter, capability: 'start', os, verdict, version: '1', at });

test('three newer works reports verify a capability on that OS only', () => {
  const v = aggregate([r('a', 'works', 1), r('b', 'works', 2), r('c', 'works', 3), r('d', 'works', 4, 'macOS 14')]);
  assert.equal(v.find((x) => x.os === 'Windows 11')?.state, 'verified-in-the-wild');
  assert.match(v.find((x) => x.os === 'Windows 11')!.summary, /verified by 3 users on Windows 11/);
  assert.equal(v.find((x) => x.os === 'macOS 14')?.state, 'mixed', 'one report on macOS proves nothing there');
});

test('two broken reports newer than every works report demote it; a later works report undoes it', () => {
  assert.equal(aggregate([r('a', 'works', 1), r('b', 'broken', 2), r('c', 'broken', 3)])[0]!.state, 'needs-rework');
  assert.equal(aggregate([r('a', 'works', 5), r('b', 'broken', 2), r('c', 'broken', 3)])[0]!.state, 'mixed', 'a newer works report outweighs older broken ones');
  assert.equal(aggregate([r('a', 'broken', 1), r('b', 'works', 2), r('c', 'works', 3), r('d', 'works', 4)])[0]!.state, 'verified-in-the-wild', 'an old broken report does not block three newer works reports');
});

test('one person counts once, by their latest report; thresholds are configurable', () => {
  const same = aggregate([r('a', 'works', 1), r('a', 'works', 2), r('a', 'works', 3)]);
  assert.equal(same[0]!.works, 1);
  assert.equal(same[0]!.state, 'mixed');
  assert.equal(aggregate([r('a', 'broken', 1), r('a', 'works', 2)])[0]!.broken, 0, 'their later report stands');
  assert.equal(aggregate([r('a', 'works', 1)], { minWorks: 1, maxBroken: 2 })[0]!.state, 'verified-in-the-wild');
});

test('the command reads exported issues, names what it would file, and reports refusals', () => {
  const issues = [issue(1, 'a', day(1), { result: 'Does not work' }), issue(2, 'b', day(2), { result: 'Does not work' }), issue(3, 'c', day(3), { consent: '' }), { number: 9, user: { login: 'z' }, body: 'unrelated', labels: [] }];
  const read = () => JSON.stringify(issues);
  const out = feedbackCommand(['analyze', 'x.json'], read);
  assert.equal(out.code, 0);
  assert.match(out.lines[0]!, /needs-rework.*would file: "Needs rework: start a project on Windows 11"/);
  assert.match(out.lines.at(-1)!, /1 submission\(s\) refused/);
  assert.equal(feedbackCommand(['check', 'x.json'], read).code, 1);
  assert.equal(feedbackCommand(['analyze', 'x.json', '--min-works', '0'], read).code, 2);
  assert.equal(feedbackCommand(['analyze', 'missing.json'], () => { throw new Error('ENOENT'); }).code, 1);
});
