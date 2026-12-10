import type { IDisposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import type { Scope } from '@moonshot-ai/agent-core-v2/_base/di/scope';
import { Emitter, type Event } from '@moonshot-ai/agent-core-v2/_base/event';
import type { CloudBrowserPolicy } from '@moonshot-ai/agent-core-v2/app/browserPolicy/browserPolicy';
import {
  BROWSER_SECTION,
  type BrowserConfig,
} from '@moonshot-ai/agent-core-v2/app/browserPolicy/configSection';
import { IBusinessSystemPromptService } from '@moonshot-ai/agent-core-v2/app/businessSystemPrompt/businessSystemPrompt';
import { IConfigService } from '@moonshot-ai/agent-core-v2/app/config/config';

import {
  observeCoreBrowserPolicy,
  type CoreBrowserPolicyInputs,
} from '../../engine/browser/browser-policy-source';
import { DESKTOP_BROWSER_MANAGED_DISABLED_REASON } from '../../engine/browser/browser-tool-definition';
import {
  resolveBrowserPolicySnapshot,
  type BrowserPolicySnapshot,
} from '../../shared/browser-policy';
import { getBrowserPreferences } from '../app/ui-state';
import { setBrowserAgentControl, setBrowserSubagentControl } from './browser-agent-control';

export const BROWSER_POLICY_DISABLED_MESSAGE =
  'Blocked by managed policy: the built-in browser is disabled';
export const BROWSER_POLICY_AGENT_ONLY_MESSAGE =
  'Blocked by managed policy: manual browsing is disabled; only agent-controlled browser tabs are allowed';
export const BROWSER_POLICY_PINNED_MESSAGE =
  'Blocked by managed policy: this browser setting is managed by your organization';

export { DESKTOP_BROWSER_MANAGED_DISABLED_REASON };

const emitter = new Emitter<BrowserPolicySnapshot>();
export const onDidChangeBrowserPolicy: Event<BrowserPolicySnapshot> = emitter.event;

let configValue: BrowserConfig | undefined;
let managedValue: BrowserConfig | undefined;
let cloudValue: CloudBrowserPolicy | undefined;
let currentSnapshot: BrowserPolicySnapshot = resolveBrowserPolicySnapshot({
  userAgentControl: true,
  userSubagentControl: false,
});

export function getBrowserPolicy(): BrowserPolicySnapshot {
  return currentSnapshot;
}

export function isBrowserAgentHardDisabled(): boolean {
  return currentSnapshot.mode === 'disabled' || managedValue?.agentControl === false;
}

export function refreshBrowserPolicyFromPreferences(): BrowserPolicySnapshot {
  const preferences = getBrowserPreferences();
  const next = resolveBrowserPolicySnapshot({
    userAgentControl: preferences.agentControl,
    userSubagentControl: preferences.subagentControl,
    ...(configValue === undefined ? {} : { config: configValue }),
    ...(managedValue === undefined ? {} : { managed: managedValue }),
    ...(cloudValue === undefined ? {} : { cloud: cloudValue }),
  });
  const changed = JSON.stringify(next) !== JSON.stringify(currentSnapshot);
  currentSnapshot = next;
  setBrowserAgentControl(next.agentControl);
  setBrowserSubagentControl(next.subagentControl);
  if (changed) emitter.fire(next);
  return next;
}

export function assertManualBrowserAllowed(): void {
  if (currentSnapshot.mode === 'disabled') throw new Error(BROWSER_POLICY_DISABLED_MESSAGE);
  if (currentSnapshot.mode === 'agent_only') throw new Error(BROWSER_POLICY_AGENT_ONLY_MESSAGE);
}

export function assertBrowserTabAllowed(agentTab: boolean): void {
  if (currentSnapshot.mode === 'disabled') throw new Error(BROWSER_POLICY_DISABLED_MESSAGE);
  if (currentSnapshot.mode === 'agent_only' && !agentTab) {
    throw new Error(BROWSER_POLICY_AGENT_ONLY_MESSAGE);
  }
}

export function applyCoreBrowserPolicy(inputs: CoreBrowserPolicyInputs): void {
  configValue = inputs.config;
  managedValue = inputs.managed;
  cloudValue = inputs.cloud;
  refreshBrowserPolicyFromPreferences();
}

export function wireBrowserPolicy(core: Scope): IDisposable {
  return observeCoreBrowserPolicy(core, applyCoreBrowserPolicy);
}

export function applyStandaloneManagedBrowserPolicy(managed: BrowserConfig | undefined): void {
  managedValue = managed;
  refreshBrowserPolicyFromPreferences();
}
