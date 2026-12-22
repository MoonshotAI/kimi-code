import type { AppModel } from './api/types';

export interface ModelSelectMenuProvider {
  id: string;
  label: string;
}

export interface ModelSelectMenuOption {
  id: string;
  label: string;
  description?: string;
  value?: string;
  selected?: boolean;
  disabled?: boolean;
  placement: 'top' | 'actions';
}

export interface ModelSelectMenuPayload {
  models: AppModel[];
  recommendedModels?: AppModel[];
  recentModels: AppModel[];
  providerModels: AppModel[];
  providers: ModelSelectMenuProvider[];
  activeProvider: string;
  activeProviderLabel: string;
  currentModelId?: string;
  currentEffort?: string;
  effortDescriptions?: Record<string, string>;
  options?: ModelSelectMenuOption[];
}

export type ModelSelectMenuAction =
  | { type: 'select-model'; modelId: string; effort?: string; fromSearch?: boolean }
  | { type: 'select-effort'; effort: string }
  | { type: 'select-provider'; providerId: string }
  | { type: 'select-option'; optionId: string };
