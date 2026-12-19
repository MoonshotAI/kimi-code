export {
  createServices,
  TestInstantiationService,
} from './testInstantiationService';
export type {
  CreateServicesOptions,
  ServiceGroup,
  ServiceRegistration,
} from './testInstantiationService';

import { type ServiceIdentifier } from './instantiation';
import {
  createAppScope,
  createScopedChildHandle,
  Scope,
  type ScopeKind,
  type ScopeSeed,
  type ScopedServices,
} from './scope';

export type ScopedTestServices = Partial<Record<ScopeKind, ScopedServices>>;

export interface ScopedTestHost {
  readonly app: Scope;
  child(kind: ScopeKind, id: string, stubs?: ScopeSeed, services?: ScopedServices): Scope;
  childOf(parent: Scope, kind: ScopeKind, id: string, stubs?: ScopeSeed, services?: ScopedServices): Scope;
  dispose(): void;
}

export function createScopedTestHost(
  appStubs: ScopeSeed = [],
  services: ScopedTestServices = {},
): ScopedTestHost {
  const app = createAppScope({ seeds: appStubs, servicesByScope: services });
  return {
    app,
    child(kind, id, stubs = [], serviceList) {
      const scoped = serviceList ?? services[kind];
      if (kind === 'program') {
        const handle = createScopedChildHandle(app.instantiation, kind, id, { seeds: stubs, services: scoped });
        return {
          id: handle.id,
          kind: handle.kind,
          accessor: handle.accessor,
          dispose: () => {
            void handle.dispose();
          },
        } as Scope;
      }
      return app.createChild(kind, id, { seeds: stubs, services: scoped });
    },
    childOf(parent, kind, id, stubs = [], serviceList) {
      return parent.createChild(kind, id, { seeds: stubs, services: serviceList ?? services[kind] });
    },
    dispose() {
      app.dispose();
    },
  };
}

export function stubPair<T>(
  id: ServiceIdentifier<T>,
  instance: T,
): readonly [ServiceIdentifier<T>, T] {
  return [id, instance];
}
