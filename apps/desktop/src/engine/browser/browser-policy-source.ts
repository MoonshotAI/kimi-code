import {
  BROWSER_SECTION,
  type BrowserConfig,
  type CloudBrowserPolicy,
  ICloudBrowserPolicyService,
  IConfigService,
  type IDisposable,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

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
  let cloudPolicy: ICloudBrowserPolicyService | undefined;
  try {
    cloudPolicy = core.accessor.get(ICloudBrowserPolicyService);
  } catch {
    cloudPolicy = undefined;
  }
  const sync = (): void => {
    onChange({
      config: config.get<BrowserConfig | undefined>(BROWSER_SECTION),
      managed: config.inspect<BrowserConfig | undefined>(BROWSER_SECTION).managedValue,
      cloud: cloudPolicy?.browserPolicy(),
    });
  };
  sync();
  const subscriptions = [
    config.onDidSectionChange((event) => {
      if (event.domain === BROWSER_SECTION) sync();
    }),
    ...(cloudPolicy === undefined ? [] : [cloudPolicy.onDidChange(sync)]),
  ];
  return {
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}
