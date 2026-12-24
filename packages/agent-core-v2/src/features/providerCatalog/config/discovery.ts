/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import { Event2 } from '#/app/event/event2';

export interface ProviderRefreshChange {
  provider_id: string;
  provider_name: string;
  added: number;
  removed: number;
}

export interface ProviderRefreshFailure {
  provider: string;
  reason: string;
}

export interface RetiredDefault {
  from: string;
  to: string;
  from_display_name: string;
}

export interface RefreshProviderModelsResponse {
  changed: ProviderRefreshChange[];
  unchanged: string[];
  failed: ProviderRefreshFailure[];
  retired_default?: RetiredDefault;
}

export type RefreshProviderModelsScope = 'all' | 'oauth';

export class ModelCatalogChanged extends Event2<{
  readonly payload: RefreshProviderModelsResponse;
}> {
  static override readonly type = 'event.model_catalog.changed';
}
export interface ModelCatalogChanged {
  readonly payload: RefreshProviderModelsResponse;
}

export interface ModelCatalogChangedEvent {
  readonly type: 'event.model_catalog.changed';
  readonly changed: readonly ProviderRefreshChange[];
  readonly unchanged: readonly string[];
  readonly failed: readonly ProviderRefreshFailure[];
  readonly retired_default?: RetiredDefault;
}

export interface RefreshProviderModelsOptions {
  readonly scope?: RefreshProviderModelsScope;
  readonly providerId?: string;
}

export interface RetiredModel {
  readonly from: string;
  readonly to: string;
  readonly fromDisplayName: string;
}

export interface IProviderDiscoveryService {
  readonly _serviceBrand: undefined;

  readonly onDidRetireModel: Event<RetiredModel>;

  refreshProviderModels(
    options?: RefreshProviderModelsOptions,
  ): Promise<RefreshProviderModelsResponse>;

  retiredModelReplacement(alias: string): string | undefined;
}

export const IProviderDiscoveryService: ServiceIdentifier<IProviderDiscoveryService> =
  createDecorator<IProviderDiscoveryService>('providerDiscovery');
