// What a page says when something on it should start by itself and this computer is not set to do that.
import { Play } from 'lucide-react';
import { Notice } from './app.tsx';
import { FormAction } from './forms.tsx';

export const Unticked = ({ onDone }: { onDone: () => void }) => (
  <Notice><span className="mb-2 block">This computer does not run scheduled jobs yet, so nothing starts by itself.</span>
    <FormAction action="schedule-install" confirm label="Let this computer run them" size="sm" icon={Play} title="Run scheduled jobs on this computer?" submit="Turn it on" description="It adds an entry to this computer's own scheduler that looks for due jobs every 15 minutes, also when OneCrew is closed. onecrew schedule uninstall removes it." fields={[]} onDone={onDone} />
  </Notice>
);
