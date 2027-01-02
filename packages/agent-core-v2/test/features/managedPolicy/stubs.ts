import { Event } from '#/_base/event';
import {
  EMPTY_MANAGED_POLICY,
  type IManagedPolicyService,
} from '#/features/managedPolicy/managedPolicy';
import {
  createPosixTrustChecker,
  createWindowsTrustChecker,
  type IManagedPolicyTrustChecker,
} from '#/features/managedPolicy/trust';

export function stubManagedPolicyService(
  overrides: Partial<IManagedPolicyService> = {},
): IManagedPolicyService {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidReload: Event.None as Event<void>,
    rootDir: '/etc/kimi/code',
    active: false,
    managedConfig: {},
    managedRawSnake: {},
    managedRules: [],
    policy: EMPTY_MANAGED_POLICY,
    managedHooks: [],
    instructions: '',
    mcpServers: {},
    managedPlugins: [],
    loadedFiles: [],
    skippedFiles: [],
    pinnedKeys: [],
    diagnostics: [],
    reload: async () => {},
    ...overrides,
  };
}

export function hostTrustChecker(): IManagedPolicyTrustChecker {
  if (process.platform === 'win32') return createWindowsTrustChecker();
  return createPosixTrustChecker(typeof process.getuid === 'function' ? process.getuid() : 0);
}
