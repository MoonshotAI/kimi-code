import { ScopeActivation } from '#/_base/di/scope';
import type { CompositionModule } from '#/app/composition/module';
import { IRestGateway, IWSGateway } from '#/app/gateway/gateway';
import { RestGateway, WSGateway } from '#/app/gateway/gatewayService';
import { IPluginMarketplaceService, PluginMarketplaceService } from '#/app/plugin/marketplaceService';
import { IPluginService } from '#/app/plugin/plugin';
import { PluginService } from '#/app/plugin/pluginService';

export function pluginModule(): CompositionModule {
  return {
    name: 'plugin',
    app: (add) => {
      add(IPluginMarketplaceService, PluginMarketplaceService, ScopeActivation.OnScopeCreated, 'plugin');
      add(IPluginService, PluginService, ScopeActivation.OnScopeCreated, 'plugin');
      add(IRestGateway, RestGateway, ScopeActivation.OnScopeCreated, 'gateway');
      add(IWSGateway, WSGateway, ScopeActivation.OnScopeCreated, 'gateway');
    },
  };
}
