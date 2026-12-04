import type { FlagDefinitionInput, FlagId } from '@moonshot-ai/agent-core-v2';

export { BETA_MASTER_CONFIG_KEY, EXPERIMENTAL_PROFILES, MASTER_ENV } from '@moonshot-ai/agent-core-v2';
export type {
  BetaMasterSwitchSource,
  BetaMasterSwitchState,
  ExperimentalBucketConfig,
  ExperimentalEffectTiming,
  ExperimentalFeatureState,
  ExperimentalFlagMap,
  ExperimentalFlagSource,
  ExperimentalProfile,
  ExperimentalStage,
  ExperimentalSurface,
  FlagDefinitionInput,
  FlagId,
  FlagSurface,
} from '@moonshot-ai/agent-core-v2';

export type FlagDefinition = FlagDefinitionInput & { readonly id: FlagId };
