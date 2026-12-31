import type { IDisposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import type { Scope } from '@moonshot-ai/agent-core-v2/_base/di/scope';
import { Emitter, type Event } from '@moonshot-ai/agent-core-v2/_base/event';
import type { CloudBrowserPolicy } from '@moonshot-ai/agent-core-v2/features/browserPolicy/browserPolicy';
import type { BrowserConfig } from '@moonshot-ai/agent-core-v2/features/browserPolicy/configSection';
import {
  observeCoreBrowserPolicy,
  type CoreBrowserPolicyInputs,
} from '../../engine/browser/browser-policy-source';
import { DESKTOP_BROWSER_MANAGED_DISABLED_REASON } from '../../engine/browser/browser-tool-definition';
import {
  DEFAULT_BROWSER_POLICY_SNAPSHOT,
  resolveBrowserPolicySnapshot,
  type BrowserPolicyMode,
  type BrowserPolicySnapshot,
} from '../../shared/browser-policy';
import { getBrowserPreferences } from '../app/ui-state';
import {
  setBrowserAgentControlPolicy,
  setBrowserSubagentControlPolicy,
} from './browser-agent-control';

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
let currentSnapshot: BrowserPolicySnapshot = DEFAULT_BROWSER_POLICY_SNAPSHOT;

function computeSnapshot(): BrowserPolicySnapshot {
  const preferences = getBrowserPreferences();
  return resolveBrowserPolicySnapshot({
    userAgentControl: preferences.agentControl,
    userSubagentControl: preferences.subagentControl,
    ...(configValue === undefined ? {} : { config: configValue }),
    ...(managedValue === undefined ? {} : { managed: managedValue }),
    ...(cloudValue === undefined ? {} : { cloud: cloudValue }),
  });
}

export function getBrowserPolicyMode(): BrowserPolicyMode {
  const localMode = managedValue?.mode ?? configValue?.mode;
  const cloudMode = cloudValue?.mode;
  if (localMode === 'disabled' || cloudMode === 'disabled') return 'disabled';
  if (localMode === 'agent_only' || cloudMode === 'agent_only') return 'agent_only';
  return 'enabled';
}

export function getBrowserPolicy(): BrowserPolicySnapshot {
  return computeSnapshot();
}

export function isBrowserAgentHardDisabled(): boolean {
  return getBrowserPolicyMode() === 'disabled' || managedValue?.agentControl === false;
}

export function refreshBrowserPolicyFromPreferences(): BrowserPolicySnapshot {
  const disabled = getBrowserPolicyMode() === 'disabled';
  setBrowserAgentControlPolicy(
    disabled ? false : (managedValue?.agentControl ?? configValue?.agentControl),
  );
  setBrowserSubagentControlPolicy(
    disabled ? false : (managedValue?.subagentControl ?? configValue?.subagentControl),
  );
  const next =
    configValue === undefined && managedValue === undefined && cloudValue === undefined
      ? DEFAULT_BROWSER_POLICY_SNAPSHOT
      : computeSnapshot();
  const changed = JSON.stringify(next) !== JSON.stringify(currentSnapshot);
  currentSnapshot = next;
  if (changed) emitter.fire(next);
  return next;
}

export function assertManualBrowserAllowed(): void {
  const mode = getBrowserPolicyMode();
  if (mode === 'disabled') throw new Error(BROWSER_POLICY_DISABLED_MESSAGE);
  if (mode === 'agent_only') throw new Error(BROWSER_POLICY_AGENT_ONLY_MESSAGE);
}

export function assertBrowserTabAllowed(agentTab: boolean): void {
  const mode = getBrowserPolicyMode();
  if (mode === 'disabled') throw new Error(BROWSER_POLICY_DISABLED_MESSAGE);
  if (mode === 'agent_only' && !agentTab) {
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
