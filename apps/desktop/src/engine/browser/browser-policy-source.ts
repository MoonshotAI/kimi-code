import type { IDisposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import type { Scope } from '@moonshot-ai/agent-core-v2/_base/di/scope';
import type { CloudBrowserPolicy } from '@moonshot-ai/agent-core-v2/app/browserPolicy/browserPolicy';
import {
  BROWSER_SECTION,
  type BrowserConfig,
} from '@moonshot-ai/agent-core-v2/app/browserPolicy/configSection';
import { IBusinessSystemPromptService } from '@moonshot-ai/agent-core-v2/app/businessSystemPrompt/businessSystemPrompt';
import { IConfigService } from '@moonshot-ai/agent-core-v2/app/config/config';

export interface CoreBrowserPolicyInputs {
  readonly config?: BrowserConfig;
  readonly managed?: BrowserConfig;
  readonly cloud?: CloudBrowserPolicy;
}

export function isCoreBrowserAgentHardDisabled(inputs: CoreBrowserPolicyInputs): boolean {
  const localMode = inputs.managed?.mode ?? inputs.config?.mode;
  return localMode === 'disabled' || inputs.cloud?.mode === 'disabled' || inputs.managed?.agentControl === false;
}

export function observeCoreBrowserPolicy(
  core: Scope,
  onChange: (inputs: CoreBrowserPolicyInputs) => void,
): IDisposable {
  const config = core.accessor.get(IConfigService);
  let business: IBusinessSystemPromptService | undefined;
  try {
    business = core.accessor.get(IBusinessSystemPromptService);
  } catch {
    business = undefined;
  }
  const sync = (): void => {
    onChange({
      config: config.get<BrowserConfig | undefined>(BROWSER_SECTION),
      managed: config.inspect<BrowserConfig | undefined>(BROWSER_SECTION).managedValue,
      cloud: business?.browserPolicy(),
    });
  };
  sync();
  const subscriptions = [
    config.onDidSectionChange((event) => {
      if (event.domain === BROWSER_SECTION) sync();
    }),
    ...(business === undefined ? [] : [business.onDidChangeBrowserPolicy(sync)]),
  ];
  return {
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}
