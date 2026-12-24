/**
 * What an agent did in a passed run, kept as a script (issue 400): a Playwright test or a Maestro flow in `qa/scripts`,
 * which the team's own tools run too. The next run repeats it with no model. What cannot be repeated is left to an agent.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Case } from './cases.ts';
import type { CaseRun } from './runs.ts';
import type { QaProject } from './settings.ts';

export interface Script { /** The code of each step, in statements that are run one after another. */ steps: string[][]; /** For each expectation, the statement that proves it. */ expect: string[] }

const isPhone = (c: Case): boolean => c.target === 'android' || c.target === 'ios';
/** Changes when the case does, because a script proves the case it was made from and no other. */
const markOf = (c: Case): string => createHash('sha256').update(JSON.stringify([c.target, c.driver, c.start, c.data, c.steps, c.expect, c.checks])).digest('hex').slice(0, 12);
export const scriptPath = (c: Case): string => `qa/scripts/${c.id}${isPhone(c) ? `.${c.target}.yaml` : '.playwright.ts'}`;
const CONFIG = `// Runs what onecrew saved from passed QA runs: npx playwright test -c qa
import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: 'scripts', testMatch: '*.playwright.ts' });
`;

/** One statement at a time, so a run knows how far it came. Names a step declares keep it whole. */
export function statements(lines: readonly string[], phone: boolean): string[] {
  const starts = phone ? /^- / : /^(await|const|let|answer) /;
  if (!phone && lines.some((l) => /^(const|let) /.test(l))) return lines.length ? [lines.join('\n')] : [];
  const out: string[] = [];
  for (const l of lines) if (starts.test(l) || !out.length) out.push(l); else out[out.length - 1] += `\n${l}`;
  return out;
}

/** The script of a passed run, or why it cannot be one. */
export function scriptText(c: Case, r: CaseRun, p: QaProject, secrets: readonly string[], size: { width: number; height: number }): { text: string } | { why: string } {
  const unproven = r.expect.findIndex((e) => !e.proof);
  if (unproven >= 0) return { why: `no words on the screen show "${r.expect[unproven]!.text}", so only an agent can judge it` };
  const mark = markOf(c), used = secrets.filter((s) => r.steps.some((x) => x.did.some((l) => l.includes(s))));
  if (isPhone(c)) {
    const app = p[c.target as 'android' | 'ios']!.app;
    return { text: [
      `# Saved by onecrew from a passed run of qa/cases/${c.id}.yaml, which repeats it before it asks a model. Case ${mark}`,
      `# On its own: maestro test${used.map((s) => ` -e ${s}=...`).join('')} ${scriptPath(c)}`,
      `appId: ${app}`, '---', '# Start', '- launchApp:', '    clearState: true', ...(c.start === '/' ? [] : [`- openLink: ${JSON.stringify(c.start)}`]),
      ...r.steps.flatMap((s) => [`# ${s.n}. ${s.text}`, ...s.did]), ...r.expect.flatMap((e) => [`# Expected: ${e.text}`, e.proof!]), '',
    ].join('\n') };
  }
  const step = (name: string, lines: readonly string[]): string[] => [`  await test.step(${JSON.stringify(name)}, async () => {`, ...lines.map((l) => (l ? `    ${l}` : l)), '  });'];
  const api = c.target === 'api', checked = c.checks.map((k) => {
    const v = JSON.stringify(k.value);
    if (api) return k.kind === 'text' || k.kind === 'no-text' ? `expect(await said(answer))${k.kind === 'text' ? '' : '.not'}.toContain(${v});` : `expect(new URL(answer.url()).pathname.endsWith(${v})).toBe(true);`;
    return k.kind === 'url' ? `await expect(page).toHaveURL(new RegExp(${JSON.stringify(`${k.value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}([?#].*)?$`)}));` : k.kind === 'title' ? `await expect(page).toHaveTitle(${v});` : `await expect(page.locator('body'))${k.kind === 'text' ? '' : '.not'}.toContainText(${v}, { useInnerText: true });`;
  });
  const url = new URL(p.url!).origin, local = (l: string): string => l.split(`'${url}/`).join("'/").split(`"${url}/`).join('"/').replace(/process\.env\['(\w+)'\]/g, 'process.env.$1!');
  return { text: [
    `// Saved by onecrew from a passed run of qa/cases/${c.id}.yaml, which repeats it before it asks a model. Case ${mark}`,
    `// On its own: npx playwright test -c qa ${c.id}, with QA_URL for another address${used.length ? ` and ${used.join(', ')} in the environment` : ''}.`,
    `import { ${api ? 'type APIResponse, ' : ''}expect, test } from '@playwright/test';`, '',
    `test.use({ baseURL: process.env.QA_URL ?? ${JSON.stringify(url)}${api ? '' : `, viewport: { width: ${size.width}, height: ${size.height} }`} });`, '',
    ...(api ? [
      `const filled = (t: string): string => t.replace(/${used.length ? used.join('|') : '(?!)'}/g, (name) => process.env[name] ?? name);`,
      "const said = async (r: APIResponse): Promise<string> => [`${r.status()} ${r.statusText()}`, ...Object.entries(r.headers()).map(([k, v]) => `${k}: ${v}`), await r.text()].join('\\n');", '',
    ] : []),
    `test(${JSON.stringify(c.name)}, async ({ ${api ? 'request' : 'page'} }) => {`,
    ...(api ? ['  let answer!: APIResponse;', '  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<APIResponse> => request.fetch(path, { method, maxRedirects: 0, headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, filled(v)])), ...(body === undefined ? {} : { data: filled(body) }) });'] : [`  await page.goto(${JSON.stringify(c.start)});`]),
    ...r.steps.flatMap((s) => step(`${s.n}. ${s.text}`, s.did.flatMap((l) => l.split('\n')).map(local))),
    ...r.expect.flatMap((e) => step(`Expected: ${e.text}`, [e.proof!])),
    ...(checked.length ? step('Checks', checked) : []),
    '});', '',
  ].join('\n') };
}

/** The saved script of a case; `why` says that there is one which cannot be repeated. */
export function readScript(root: string, c: Case): Script | { why: string } | undefined {
  const file = join(root, scriptPath(c));
  if (!existsSync(file)) return undefined;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  if (!lines[0]?.endsWith(` Case ${markOf(c)}`)) return { why: 'the case changed since its script was saved' };
  const phone = isPhone(c), parts = new Map<string, string[]>();
  let part: string[] | undefined;
  for (const l of lines.slice(2)) {
    const name = phone ? /^# (.+)$/.exec(l)?.[1] : /^ {2}await test\.step\((".*"), async \(\) => \{$/.exec(l)?.[1];
    if (name) { part = []; parts.set(phone ? name : (JSON.parse(name) as string), part); } else if (!phone && l === '  });') part = undefined; else if (l.trim()) part?.push(phone ? l : l.slice(4));
  }
  const steps = c.steps.map((t, i) => parts.get(`${i + 1}. ${t}`)), expect = c.expect.map((t) => parts.get(`Expected: ${t}`)?.join('\n'));
  if (steps.some((s) => !s) || expect.some((e) => !e)) return { why: 'its script was changed and no longer names every step' };
  return { steps: steps.map((s) => statements(s!, phone)), expect: expect as string[] };
}

/** Writes a script into the repository. */
export function saveScript(root: string, path: string, text: string): void {
  if (!/^qa\/scripts\/[\w-]+\.(playwright\.ts|android\.yaml|ios\.yaml)$/.test(path)) throw new Error(`'${path}' is not a script of a QA case`);
  const file = join(root, path), config = join(root, 'qa', 'playwright.config.ts');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (path.endsWith('.playwright.ts') && !existsSync(config)) writeFileSync(config, CONFIG);
}
