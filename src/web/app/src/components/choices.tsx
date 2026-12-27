// The choices more than one form asks for: the account, model and thinking an agent works with, and where a result goes.
import { SlidersHorizontal, UserPen } from 'lucide-react';
import { can } from '../api.ts';
import { FormAction, type FormField, type Values } from './forms.tsx';

export interface AgentAccount { id: string; provider: string; label: string }
export type Models = Record<string, string[]>;
export const AGENT_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };
export const agentName = (p: string): string => AGENT_NAMES[p] ?? p;
export const accountName = (a: AgentAccount): string => (a.label && a.label !== a.id && a.label !== a.provider ? `${agentName(a.provider)}: ${a.label}` : `${agentName(a.provider)} (${a.id})`);

/** `sizes`: a model can also be asked for by how much the work needs. */
export function agentFields(o: { accounts: readonly AgentAccount[]; models?: Models | undefined; now?: { account?: string; model?: string; effort?: string }; any?: string; sizes?: boolean; effort?: boolean }): FormField[] {
  const provider = (v: Values): string => o.accounts.find((a) => a.id === (v.account ?? o.accounts[0]?.id))?.provider ?? '';
  const known = (v: Values): { value: string; label: string }[] => {
    const names = [...new Set([...(o.models?.[provider(v)] ?? []), ...(o.now?.model && o.now.account === v.account ? [o.now.model] : [])])].filter((m) => !['light', 'standard', 'heavy'].includes(m));
    return [{ value: '', label: 'The right size for each task' }, ...(o.sizes ? [{ value: 'light', label: 'Light: quickest and cheapest' }, { value: 'standard', label: 'Standard' }, { value: 'heavy', label: 'Heavy: most able' }] : []), ...names.map((m) => ({ value: m, label: m }))];
  };
  return [
    { name: 'account', label: 'Account', kind: 'select', value: o.now?.account ?? (o.any ? '' : o.accounts[0]?.id ?? ''), options: [...(o.any ? [{ value: '', label: o.any }] : []), ...o.accounts.map((a) => ({ value: a.id, label: accountName(a) }))] },
    { name: 'model', label: 'Model', kind: 'select', value: o.now?.model ?? '', options: known, when: (v) => Boolean(v.account) || o.sizes === true },
    ...(o.effort ? [{ name: 'effort', label: 'Thinking', kind: 'select' as const, value: o.now?.effort ?? '', options: [{ value: '', label: 'As the model decides' }, { value: 'low', label: 'Low: quickest' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High: most careful' }] }] : []),
  ];
}

export interface Places { inbox?: boolean; repo?: string; folder?: string; apps?: string[]; always?: boolean; said?: string }
export interface MySettings {
  words: { chat: string; agents: string; roles: Record<string, string> }; results: Record<string, Places>; assistants: { name: string; title: string }[];
  places: { /** Why GitHub cannot be written to, when it cannot. */ github?: string; repos: string[]; folders: { value: string; label: string }[]; apps: { value: string; label: string }[] }; models: Models; reads: boolean;
}
/** Where a result goes. What is not connected is not offered, and the hint says where to connect it. */
export function placeFields(s: MySettings | undefined, now?: Places, o: { inbox?: 'choice' | 'always' | 'no'; title?: string } = {}): FormField[] {
  const p = s?.places, missing = [p?.folders.length ? '' : 'Google Drive', p?.apps.length ? '' : 'a chat app'].filter(Boolean);
  return [
    ...((o.inbox ?? 'choice') === 'choice' ? [{ name: 'inbox', label: 'Your Inbox', kind: 'check' as const, value: now?.inbox !== false }] : []),
    { name: 'repo', label: 'As a GitHub issue in', kind: 'select', value: now?.repo ?? '', options: [{ value: '', label: 'No issue' }, ...(p?.repos ?? [])] },
    ...(p?.folders.length ? [{ name: 'folder', label: 'As a Google Drive document in', kind: 'tree' as const, value: now?.folder ?? '', options: p.folders, hint: 'Press the chosen folder again for none' }] : []),
    ...(p?.apps.length ? [{ name: 'apps', label: 'As a message to you in', kind: 'checks' as const, value: now?.apps ?? [], options: p.apps }] : []),
    ...(o.inbox === 'no' ? [] : [{ name: 'always', label: 'Also when it found nothing', kind: 'check' as const, value: now?.always === true, ...(missing.length ? { hint: `For ${missing.join(' and ')} too: connect and link yourself on the Connections page` } : {}) }]),
  ];
}

export function ResultPlaces({ of, name, s, onDone }: { of: string; name: string; s: MySettings | undefined; onDone: () => void }) {
  if (!s || !can('my-results')) return null;
  const now = s.results[of] ?? { inbox: true, always: true }, role = of.startsWith('role:');
  return <FormAction action="my-results" extra={{ of }} label="Results" size="sm" variant="ghost" icon={SlidersHorizontal} title={`Where the results of ${name} go`} submit="Save" onDone={onDone}
    description={role ? 'For you only. What it finds is in the company\'s Inbox in any case.' : 'Each time it ends, what it did is sent there.'} fields={placeFields(s, now, role ? { inbox: 'always' } : {})} />;
}

export function MyWords({ role, title, s, onDone }: { role: string; title: string; s: MySettings | undefined; onDone: () => void }) {
  if (!s || !can('my-words') || !s.assistants.some((a) => a.name === role)) return null;
  return <FormAction action="my-words" extra={{ role }} label="For me" size="sm" variant="ghost" icon={UserPen} title={`How ${title} works with you`} submit="Save" onDone={onDone}
    description="Used when you ask it in the chat. It counts for you only, and never lets it read more than you may." fields={[{ name: 'words', label: 'Your instructions', kind: 'area', value: s.words.roles[role] ?? '', placeholder: 'I look after sales. Give me numbers first, in a table.' }]} />;
}
