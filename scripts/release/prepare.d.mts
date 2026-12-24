// Types of prepare.mjs, for the tests that import it.
export interface Change { title: string; kind: string }
export interface Contribution { pr: number; by: string }
export const GROUPS: [string, string][];
export function bump(current: string, part: string): string;
export function versionEdits(read: (file: string) => string, from: string, to: string): [string, string, string][];
export function parseChange(text: string): Change | null;
export function contributions(log: string): Contribution[];
export function answered(log: string): number[];
export function notes(version: string, date: string, changes: Change[], contributed: Contribution[], repo: string): string;
export function isFirst(changelog: string | undefined): boolean;
export function firstNotes(version: string, date: string, capabilities: [string, string][]): string;
export function withRelease(changelog: string, section: string, version: string): string;
export function sectionOf(changelog: string, version: string): string | null;
export function lastTag(): string | null;
export function isOnlyRelease(changelog: string): boolean;
