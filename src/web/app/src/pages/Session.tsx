// Starting an agent session. Its conversation is components/SessionPanel.tsx.
import { Play } from 'lucide-react';
import { useApi } from '../api.ts';
import { navigate } from '../router.ts';
import { Button } from '../components/ui/button.tsx';
import { FormAction } from '../components/forms.tsx';

interface Accounts { found?: { id: string; name: string }[]; accounts: { id: string; name: string; signedOut: boolean }[]; chosen?: string }

export function StartSession({ variant = 'outline', onStarted }: { variant?: 'default' | 'outline'; onStarted: (id: string) => void }) {
  const { data, reload } = useApi<Accounts>('agent-accounts');
  if (!data) return <Button variant={variant} disabled><Play />Start a session</Button>;
  if (!data.accounts.length && data.found?.length) {
    return <FormAction action="account-use" label="Connect an agent" variant={variant} title="Connect an agent" submit="Connect" onDone={reload} description="These are signed in on this computer. OneCrew uses the one you choose, with its own sign-in, and stores no password or key."
      fields={[{ name: 'provider', label: 'Agent', kind: 'select', required: true, options: data.found.map((f) => ({ value: f.id, label: f.name })) }]} />;
  }
  if (!data.accounts.length) return <Button variant={variant} onClick={() => navigate('/setup')}>Connect an agent</Button>;
  return <FormAction action="session-start" label="Start a session" variant={variant} icon={Play} title="Start a session" submit="Start" onDone={(r) => { if (r.id) onStarted(r.id); }}
    description="The agent works in this workspace, with its rules and checks. You can carry it on here or in the terminal."
    fields={[
      { name: 'account', label: 'Agent', kind: 'select', required: true, options: data.accounts.map((a) => ({ value: a.id, label: `${a.name}${a.signedOut ? ' (not signed in)' : ''}` })), ...(data.chosen ? { value: data.chosen } : {}) },
      { name: 'request', label: 'What to do', kind: 'area', required: true },
      { name: 'edits', label: 'It may edit files', kind: 'check', hint: 'Otherwise it only reads. You can change this at any time in the conversation.' },
    ]} />;
}
