import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import { registerConfigSection } from '#/app/config/configSectionContributions';

import {
  ExperimentalConfigSchema,
  experimentalFromToml,
  experimentalToToml,
} from './experimentalConfig';
import type {
  ExperimentalEffectTiming,
  ExperimentalProfile,
  ExperimentalStage,
  FlagId,
  IFlagRegistry,
} from './flagRegistry';

export type ExperimentalFlagMap = Record<string, boolean>;

export type ExperimentalFlagConfig = Partial<Record<FlagId, boolean>>;

export const EXPERIMENTAL_SECTION = 'experimental';

registerConfigSection(EXPERIMENTAL_SECTION, ExperimentalConfigSchema, {
  fromToml: experimentalFromToml,
  toToml: experimentalToToml,
});

export type BetaMasterSwitchSource = 'env' | 'config' | 'default';

export interface BetaMasterSwitchState {
  readonly profile: ExperimentalProfile;
  readonly enabled: boolean;
  readonly source: BetaMasterSwitchSource;
  readonly env: string;
  readonly configValue?: boolean;
}

export type ExperimentalFlagSource =
  | 'env'
  | 'master-env'
  | 'beta-config'
  | 'config'
  | 'default';

export interface ExperimentalFeatureState {
  readonly id: FlagId;
  readonly title: string;
  readonly description: string;
  readonly stage: ExperimentalStage;
  readonly effectTiming: ExperimentalEffectTiming;
  readonly env: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly source: ExperimentalFlagSource;
  readonly configValue?: boolean;
}

export interface IFlagService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly registry: IFlagRegistry;
  readonly profile: ExperimentalProfile;
  readonly onDidChangeFlags: Event<void>;
  betaState(): BetaMasterSwitchState;
  enabled(id: FlagId): boolean;
  snapshot(): ExperimentalFlagMap;
  enabledIds(): readonly FlagId[];
  exposedIds(): readonly FlagId[];
  explain(id: FlagId): ExperimentalFeatureState | undefined;
  explainAll(): readonly ExperimentalFeatureState[];
  setConfigOverrides(overrides: ExperimentalFlagConfig | undefined): void;
}

export const IFlagService: ServiceIdentifier<IFlagService> =
  createDecorator<IFlagService>('flagService');
