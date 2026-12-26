/**
 * What setup shows, as data beside the words it prints. The terminal prints; a page draws the parts and one form at a
 * time from this. Both ask the same questions in the same order, and a question without a form is still asked by its words.
 */

export interface SetupChoice { value: string; label: string; note?: string }

export interface SetupForm {
  /** The question in one plain line. */
  label: string;
  help?: string;
  /** `checks` answers with the ticked values, separated by commas; `names` with `value=typed` for each changed row. */
  kind: 'choice' | 'checks' | 'yesno' | 'text' | 'names';
  options?: readonly SetupChoice[];
  /** Filled in beforehand: a text, or the ticked values separated by commas. */
  value?: string;
  /** What `checks` answers when nothing is ticked. */
  none?: string;
  /** A way past the question without answering it. */
  skip?: { value: string; label: string };
  /** What was chosen so far, before the last yes. A row with a step can be changed by answering with its number. */
  review?: readonly { step?: number; label: string; value: string }[];
}

export type SetupState = 'done' | 'set' | 'skipped' | 'left';

export type SetupEvent =
  /** A part begins. `saves` says whether each part is saved by itself or everything at the end, where going back is possible. */
  | { part: number; titles: readonly string[]; why: string; saves: 'each' | 'end' }
  /** A part ended by itself, with what it came to and where else it is managed. */
  | { ended: number; state: SetupState; note: string; command?: string; page?: { path: string; label: string } };

/** A label written for a terminal, `Name      what it is`, as a choice with its note. */
export function choice(value: string, text: string): SetupChoice {
  const [label = text, ...rest] = text.split(/\s{2,}/);
  return { value, label, ...(rest.length ? { note: rest.join(' ') } : {}) };
}
