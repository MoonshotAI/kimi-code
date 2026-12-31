import { existsSync } from 'node:fs';

import type { IDisposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import type { ILogService } from '@moonshot-ai/agent-core-v2/_base/log/log';
import type { IBootstrapService } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
import {
  BROWSER_SECTION,
  type BrowserConfig,
} from '@moonshot-ai/agent-core-v2/features/browserPolicy/configSection';
import { ConfigRegistry } from '@moonshot-ai/agent-core-v2/app/config/configService';
import {
  ManagedPolicyService,
  resolveManagedRoot,
} from '@moonshot-ai/agent-core-v2/features/managedPolicy/managedPolicyService';
import {
  createPosixTrustChecker,
  createWindowsTrustChecker,
} from '@moonshot-ai/agent-core-v2/features/managedPolicy/trust';

import { applyStandaloneManagedBrowserPolicy } from './browser-policy';

export function wireStandaloneManagedBrowserPolicy(
  platform: NodeJS.Platform = process.platform,
): IDisposable {
  const rootDir = resolveManagedRoot(platform);
  if (!existsSync(rootDir)) return { dispose: () => {} };
  const registry = new ConfigRegistry();
  const trust = platform === 'win32' ? createWindowsTrustChecker() : createPosixTrustChecker();
  const bootstrap = { platform } as IBootstrapService;
  const log = { warn: () => {}, error: () => {} } as unknown as ILogService;
  const policy = new ManagedPolicyService(bootstrap, registry, trust, log, {
    _serviceBrand: undefined,
    rootDir,
  });
  const sync = (): void => {
    applyStandaloneManagedBrowserPolicy(policy.managedConfig[BROWSER_SECTION] as BrowserConfig | undefined);
  };
  sync();
  const subscription = policy.onDidReload(sync);
  return {
    dispose: () => {
      subscription.dispose();
      policy.dispose();
      registry.dispose();
    },
  };
}
