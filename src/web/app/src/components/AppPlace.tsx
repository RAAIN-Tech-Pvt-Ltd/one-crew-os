// Where the app of a project answers for its tests, and how a pull request's own copy of it is started.
import { MonitorCheck } from 'lucide-react';
import { useApi } from '../api.ts';
import { FormAction } from './forms.tsx';

export interface AppPlace { name: string; url?: string; install?: string; start?: string; preview?: string }

export function SayWhere({ apps, pulls = false, onDone }: { apps: AppPlace[]; pulls?: boolean; onDone: () => void }) {
  const status = useApi<{ projects: { name: string }[]; entries: { name: string; address?: string }[] }>('status'), here = status.data;
  const names = [...new Set([...apps.map((a) => a.name), ...(here?.projects ?? []).map((p) => p.name)])], one = apps.length === 1 ? apps[0] : undefined;
  // The form opens with what is known, so it waits for that instead of changing under the person's hands.
  if (!here && !status.error) return null;
  const running = here?.entries.find((e) => e.address);
  return <FormAction action="qa-app" label={pulls ? 'Say how a copy is started' : one ? 'Change' : 'Say where the app is'} icon={MonitorCheck} size="sm" title={pulls ? 'How a pull request\'s app is started' : 'Where the app is'} submit="Save" onDone={onDone}
    description={pulls ? 'Each pull request is tested in a copy of its own. Give the commands that start one, or the address your previews get.' : 'Tests open this address and nothing else on the web. It is saved in the repository, in .onecrew/qa.json.'}
    fields={[
      names.length ? { name: 'project', label: 'Project', kind: 'select', required: true, options: names.map((n) => ({ value: n, label: n })), value: one?.name ?? running?.name ?? names[0]! } : { name: 'project', label: 'Project', required: true, value: 'app' },
      { name: 'url', label: 'The address it answers at', required: true, value: one?.url ?? running?.address ?? '', placeholder: 'http://localhost:3000' },
      ...(pulls ? [{ name: 'install', label: 'What installs it', value: one?.install ?? '', placeholder: 'npm ci' }, { name: 'start', label: 'What starts it', value: one?.start ?? '', placeholder: 'npm run dev' },
        { name: 'preview', label: 'Or the address its preview gets', value: one?.preview ?? '', placeholder: 'https://shop-*.vercel.app', hint: '* stands for the part that changes.' }] : []),
    ]} />;
}
