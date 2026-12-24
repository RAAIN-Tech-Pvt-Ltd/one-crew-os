#!/usr/bin/env node
// Looks at new feedback issues in the public repository, by rule: labels what carries a secret or looks like spam for a
// person to read, points a likely duplicate at the earlier issue, and prints the open feedback by area. It never closes
// an issue. The scheduled workflow in the public repository runs it; the rules are src/core/feedback-triage.ts.
// Dry run by default: it prints what it would do.
//
//   node scripts/release/triage-feedback.mjs [--repo owner/name] [--apply]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groups, triage } from '../../src/core/feedback-triage.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(input ? { input } : {}) });

/** Every open feedback issue, a page of a hundred at a time. */
function openFeedback(repo, call) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const got = JSON.parse(call(['api', `repos/${repo}/issues?state=open&labels=feedback&per_page=100&page=${page}`]));
    all.push(...got.filter((i) => !i.pull_request));
    if (got.length < 100) break;
  }
  return all;
}

/** Triage with `call` standing for the gh program; returns the lines to print. */
export function run(repo, { apply = false, call = gh } = {}) {
  const issues = openFeedback(repo, call);
  const lines = [];
  for (const d of triage(issues)) {
    lines.push(`#${d.issue}: ${d.add.join(', ')}${d.comment ? ` (says: ${d.comment.split('. ')[0]}.)` : ''}`);
    if (!apply) continue;
    // The comment first: were the label first and the comment refused, the next run would skip the issue in silence.
    if (d.comment) call(['api', '-X', 'POST', `repos/${repo}/issues/${d.issue}/comments`, '--input', '-'], JSON.stringify({ body: d.comment }));
    call(['api', '-X', 'POST', `repos/${repo}/issues/${d.issue}/labels`, '--input', '-'], JSON.stringify({ labels: d.add }));
  }
  if (!lines.length) lines.push('no new feedback');
  for (const g of groups(issues)) lines.push(`${g.area}: ${g.count} open (${g.issues.map((n) => `#${n}`).join(', ')})`);
  if (!apply) lines.push('dry run: nothing changed (add --apply)');
  return lines;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--repo');
  const repo = i > 0 ? process.argv[i + 1] : JSON.parse(readFileSync(join(ROOT, 'scripts', 'release', 'public-manifest.json'), 'utf8')).publicRepo;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) { console.error('--repo takes owner/name'); process.exit(2); }
  console.log(run(repo, { apply: process.argv.includes('--apply') }).join('\n'));
}
