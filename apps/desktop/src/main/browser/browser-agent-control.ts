import type { DesktopBrowserAgentControl } from './browser-tool';
import { getBrowserPreferences } from '../app/ui-state';

function createControl(readStored: () => boolean) {
  const listeners = new Set<(enabled: boolean) => void>();
  let stored: boolean | undefined;
  let policyOverride: boolean | undefined;
  const read = (): boolean => policyOverride ?? (stored ??= readStored());
  const update = (notify: () => void): void => {
    const previous = read();
    notify();
    const next = read();
    if (previous === next) return;
    for (const listener of listeners) listener(next);
  };
  return {
    control: {
      enabled: read,
      onDidChange(listener: (enabled: boolean) => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    } satisfies DesktopBrowserAgentControl,
    setStored: (value: boolean): void => {
      update(() => { stored = value; });
    },
    setPolicy: (value: boolean | undefined): void => {
      if (policyOverride === value) return;
      update(() => { policyOverride = value; });
    },
  };
}

const agent = createControl(() => getBrowserPreferences().agentControl);
export const browserAgentControl = agent.control;
export const setBrowserAgentControl = agent.setStored;
export const setBrowserAgentControlPolicy = agent.setPolicy;

const subagent = createControl(() => getBrowserPreferences().subagentControl);
export const browserSubagentControl = subagent.control;
export const setBrowserSubagentControl = subagent.setStored;
export const setBrowserSubagentControlPolicy = subagent.setPolicy;
