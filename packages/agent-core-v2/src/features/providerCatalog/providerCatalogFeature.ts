import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IHostRequestHeaders } from './catalog/model/host-request-headers';
import { IModelOAuthTokens } from './catalog/model/model-oauth';
import { IProviderCatalogService, ProviderCatalogService } from './catalog/providerCatalogService';
import { IProviderDiscoveryService } from './config/discovery';
import { ProviderDiscoveryService } from './config/discoveryService';
import { HostRequestHeadersAdapter } from './config/hostRequestHeadersAdapter';
import { IKosongConfigService } from './config/kosongConfig';
import { KosongConfigService } from './config/kosongConfigService';
import { IModelsDevImportService } from './config/modelsDevImport';
import { ModelsDevImportService } from './config/modelsDevImportService';
import { ModelOAuthTokenAdapter } from './config/oauthTokenAdapter';

export class ProviderCatalogFeature extends Feature {
  static override readonly name = 'providerCatalog';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IProviderCatalogService, ProviderCatalogService);
    this.contributeService(LifecycleScope.App, IKosongConfigService, KosongConfigService);
    this.contributeService(LifecycleScope.App, IProviderDiscoveryService, ProviderDiscoveryService);
    this.contributeService(LifecycleScope.App, IModelsDevImportService, ModelsDevImportService);
    this.contributeService(LifecycleScope.App, IModelOAuthTokens, ModelOAuthTokenAdapter);
    this.contributeService(LifecycleScope.App, IHostRequestHeaders, HostRequestHeadersAdapter, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}

registerFeature(ProviderCatalogFeature);
