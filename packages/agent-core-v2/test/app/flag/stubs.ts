import type { IFlagService } from '#/app/flag/flag';
import type {
  BetaMasterSwitchState,
  ExperimentalFeatureState,
  ExperimentalFlagConfig,
  ExperimentalFlagMap,
} from '#/app/flag/flag';
import type { ExperimentalProfile, IFlagRegistry } from '#/app/flag/flagRegistry';

export function stubFlag(enabled: boolean | ((id: string) => boolean) = false): IFlagService {
  const isEnabled = typeof enabled === 'function' ? enabled : (): boolean => enabled;
  const registry: IFlagRegistry = {
    _serviceBrand: undefined,
    register: () => ({ dispose: () => {} }),
    get: () => undefined,
    list: () => [],
  };
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    registry,
    profile: 'cli',
    onDidChangeFlags: () => ({ dispose: () => {} }),
    betaState: (): BetaMasterSwitchState => ({
      profile: 'cli',
      enabled: false,
      source: 'default',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    }),
    enabled: isEnabled,
    snapshot: (): ExperimentalFlagMap => ({}),
    enabledIds: () => [],
    exposedIds: () => [],
    explain: (): ExperimentalFeatureState | undefined => undefined,
    explainAll: () => [],
    setConfigOverrides: (_overrides: ExperimentalFlagConfig | undefined) => {},
  };
}
