/**
 * The kinds of feedback, in one place: the public repository's issue forms, the website's Feedback page and the form
 * for people without a GitHub account all use these, so an issue reads the same however it was sent (issue 115).
 */
export type Kind = 'bug' | 'suggestion' | 'improvement';
export interface Form { template: string; title: string; what: string; labels: string[]; description: string }

export const FORMS: Record<Kind, Form> = {
  bug: { template: 'bug_report.yml', title: 'Bug report', what: 'Something works wrongly', labels: ['bug', 'feedback'], description: 'What happened, and what you expected' },
  suggestion: { template: 'suggestion.yml', title: 'Suggestion', what: 'An idea for something new', labels: ['suggestion', 'feedback'], description: 'Description' },
  improvement: { template: 'improvement.yml', title: 'Improvement', what: 'Something that works but could be better', labels: ['improvement', 'feedback'], description: 'Description' },
};
export const KINDS = Object.keys(FORMS) as Kind[];
export const isKind = (v: string): v is Kind => (KINDS as string[]).includes(v);

export const AREAS = ['Setup and install', 'Terminal and deck', 'Local web', 'Agents and accounts', 'Checks and standards', 'Schedules and jobs', 'Docs and website', 'Other'];
export const SYSTEMS = ['Windows 11', 'Windows 10', 'macOS 15', 'macOS 14', 'macOS 13 or older', 'Linux (Debian or Ubuntu)', 'Linux (Fedora or RHEL)', 'Linux (other)'];

/** A page of the site a person came from: a plain path, or nothing. */
export const pageOf = (v: string): string => (/^[a-z0-9][a-z0-9/._-]{0,119}$/i.test(v) && !v.includes('..') ? v : '');
