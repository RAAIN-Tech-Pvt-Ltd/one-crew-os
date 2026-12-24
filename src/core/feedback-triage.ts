/**
 * The first look at feedback in the public repository, by rule and without a model (issue 115): what carries a secret,
 * what looks like spam, and what says the same as an open issue. It only labels and comments. Closing an issue, or
 * deciding that two really are one, stays with a person.
 */
import { AREAS } from './feedback-forms.ts';
import { fields, refusals, type Issue } from './feedback.ts';

export interface OpenIssue extends Issue { created_at?: string }

const LINK = /https?:\/\/\S+/gi;
const SOLD = /\b(casino|betting|viagra|cialis|backlinks?|seo (services?|expert|agency)|crypto (giveaway|investment)|forex|escort|payday loans?|guest post|telegram channel|whatsapp group)\b/i;
/** The words that carry the meaning: three letters or more, without the ones every report has. */
const COMMON = new Set('the and for that with this from when what have has not are was were but you your can does did its into then than get gets got would should could will just also only onecrew crew using use used after before there here page please like'.split(' '));
const words = (s: string): string[] => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]{2,}/gu) ?? []).filter((w) => !COMMON.has(w));

/** Why a submission looks like spam; none for an ordinary one. Held for a person, never dropped. */
export function spamReasons(title: string, text: string): string[] {
  const all = `${title}\n${text}`;
  const out: string[] = [];
  const links = all.match(LINK) ?? [];
  if (links.length > 3) out.push(`${links.length} links`);
  if (SOLD.test(all)) out.push('words of an advertisement');
  const w = words(all.replace(LINK, ' '));
  const most = Math.max(0, ...Object.values(w.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), Object.create(null) as Record<string, number>)));
  if (w.length >= 12 && most / w.length > 0.4) out.push('one word over and over');
  if (/(.)\1{14,}/u.test(all.replace(/[-=_*#~.\s]/g, ''))) out.push('one character over and over');
  if (links.length && !w.length) out.push('nothing but a link');
  return out;
}

/** How alike two texts are, from 0 to 1: the share of their words they have in common. */
export function likeness(a: string, b: string): number {
  const x = new Set(words(a)), y = new Set(words(b));
  if (x.size < 3 || y.size < 3) return 0;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both);
}
const SAME = 0.6;

const labelsOf = (i: Issue): string[] => (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name ?? ''));
/** What the person wrote: the title and the answers that describe it, not the form around them. */
const said = (i: Issue): string => {
  const f = fields(i.body ?? '');
  return [i.title ?? '', f['short title'], f.description, f['what happened, and what you expected'], f.steps].filter(Boolean).join('\n');
};

export interface Decision { issue: number; add: string[]; comment?: string }

/** What to do with each open feedback issue that has not been looked at. The rest are read only to compare with. */
export function triage(issues: OpenIssue[]): Decision[] {
  const feedback = issues.filter((i) => labelsOf(i).includes('feedback')).sort((a, b) => a.number - b.number);
  const out: Decision[] = [];
  for (const i of feedback) {
    if (labelsOf(i).includes('triaged')) continue;
    const contact = fields(i.body ?? '').contact ?? '';
    const secret = refusals(`${i.title ?? ''}\n${i.body ?? ''}`, contact);
    if (secret.length) {
      out.push({ issue: i.number, add: ['triaged', 'needs-review'], comment: `This issue ${secret.join(' and ')}. Anyone can read it here: please replace the key or password where it is used, then edit this issue to take it out. GitHub keeps earlier versions of an edited issue, so changing the key is what protects you.` });
      continue;
    }
    const spam = spamReasons(i.title ?? '', said(i));
    if (spam.length) { out.push({ issue: i.number, add: ['triaged', 'needs-review'] }); continue; }
    const earlier = feedback.filter((o) => o.number < i.number && !labelsOf(o).includes('needs-review') && !labelsOf(o).includes('possible-duplicate'))
      .map((o) => ({ o, like: likeness(said(o), said(i)) })).sort((a, b) => b.like - a.like)[0];
    if (earlier && earlier.like >= SAME) { out.push({ issue: i.number, add: ['triaged', 'possible-duplicate'], comment: `This looks like the same thing as #${earlier.o.number}. A maintainer will check. If it is different, say how and it stays open on its own.` }); continue; }
    out.push({ issue: i.number, add: ['triaged'] });
  }
  return out;
}

/** The open feedback by area and kind, for one summary line each. */
export function groups(issues: OpenIssue[]): { area: string; count: number; issues: number[] }[] {
  const by = new Map<string, number[]>();
  for (const i of issues.filter((x) => labelsOf(x).includes('feedback'))) {
    const area = fields(i.body ?? '').area ?? '';
    const key = AREAS.includes(area) ? area : 'Other';
    by.set(key, [...(by.get(key) ?? []), i.number]);
  }
  return [...by].map(([area, n]) => ({ area, count: n.length, issues: n.sort((a, b) => a - b) })).sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));
}
