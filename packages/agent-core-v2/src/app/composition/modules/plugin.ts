import { ScopeActivation } from '#/_base/di/scope';
import type { CompositionModule } from '#/app/composition/module';
import { IRestGateway, IWSGateway } from '#/app/gateway/gateway';
import { RestGateway, WSGateway } from '#/app/gateway/gatewayService';

export function pluginModule(): CompositionModule {
  return {
    name: 'plugin',
    app: (add) => {
      add(IRestGateway, RestGateway, ScopeActivation.OnScopeCreated, 'gateway');
      add(IWSGateway, WSGateway, ScopeActivation.OnScopeCreated, 'gateway');
    },
  };
}
