// Types of issue-qa.mjs, for the tests that import it.
export interface Criterion { criterion: string; test?: string; names?: string[]; run?: string[]; expect?: string; exit?: number; timeout?: number; in?: 'repo'; file?: string; has?: string[]; lacks?: string[]; person?: string }
export interface Spec { issue: number; title?: string; criteria: Criterion[] }
export interface TestResult { name: string; state: 'pass' | 'fail' | 'skip' }
export interface Checked { status: 'pass' | 'fail' | 'person'; proof: string }
export interface Outcome { kind: 'passed' | 'person' | 'failed' | 'stale'; reason?: string }
export interface Issue { number?: number; title?: string; state?: string; body?: string | null }
export interface ProcessResult { code: number | null; output: string }
export type Run = (command: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }) => Promise<ProcessResult>;
export type Tests = (file: string) => Promise<{ results: TestResult[]; crashed: boolean }>;
export interface GitHubApi { issue(n: number): Issue; comments(n: number): { body?: string }[]; comment(n: number, body: string): unknown; close(n: number): unknown }
export const ROOT: string;
export const CHECKS: string;
export const MARK: string;
export function normalize(text: string): string;
export function issueCriteria(body: string | null | undefined): string[] | null;
export function readCheckFile(file: string): Spec;
export function checkFiles(dir?: string, only?: (number | string)[]): string[];
export function parseTap(output: string): TestResult[];
export function judgeTests(results: TestResult[], names: string[]): string[];
export function testRunner(o?: { root?: string; run?: Run; parallel?: number }): Tests;
export function checkCriterion(c: Criterion, o?: { root?: string; tests?: Tests; run?: Run; runs?: Map<string, Promise<ProcessResult>> }): Promise<Checked>;
export function outcome(issue: Issue, spec: Spec, checked: Checked[]): Outcome;
export function proofComment(o: { number: number; sha: string; node: string; date: string; result: Outcome; spec: Spec; checked: Checked[] }): string;
export function lastProof(comments: { body?: string }[]): { sha: string; kind: string } | null;
export function gitHub(repo?: string): GitHubApi;
export function qa(o: { issues?: (number | string)[]; apply?: boolean; github: GitHubApi; sha: string; root?: string; dir?: string; log?: (line: string) => void; node?: string; date?: string; tests?: Tests }): Promise<{ number: number; kind: string }[]>;
export function draft(issue: Issue): string;
