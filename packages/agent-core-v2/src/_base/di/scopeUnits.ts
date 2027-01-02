import { onUnexpectedError } from '../errors/unexpectedError';
import type { IDisposable } from './lifecycle';
import { Ledger, type LedgerEntry } from '../lifecycle/ledger';
import type { StoredRecord } from './collection';
import {
  FiberRuntime,
  isClassRecipe,
  ScopeUnits,
  type EffectBody,
  type FiberHost,
  type ServiceRecipe,
  type TokenProvideCore,
} from './fiber';
import type { ServiceIdentifier } from './instantiation';
import type { InstantiationService } from './instantiationService';
import type { ScopeKind } from './scope';

function seedRespectingHost(container: InstantiationService, host: FiberHost): FiberHost {
  const seeded = (id: ServiceIdentifier<unknown>): TokenProvideCore | undefined => {
    if (!container.hasSeed(id)) {
      return undefined;
    }
    return {
      uid: () => container.seedUid(id),
      dispose: () => Promise.resolve(),
      release: () => {},
    };
  };
  const scopeHost: FiberHost = {
    ...host,
    provideToken: (id, descriptor, options) =>
      seeded(id) ?? host.provideToken(id, descriptor, options),
    provideTokenInstance: (id, instance) =>
      seeded(id) ?? host.provideTokenInstance(id, instance),
    constructService: (ctor, config) => host.constructService(ctor, config, scopeHost),
  };
  return scopeHost;
}

export function watchScopeUnits(container: InstantiationService, kind: ScopeKind): void {
  if (container.cascadeDisposed) {
    return;
  }
  const token = ScopeUnits(kind);
  const host = seedRespectingHost(container, container.fiberHost);
  const view = host.collectionView(token);
  const foldLedger = new Ledger(`scope-units:${kind}`);
  container.anchorKernelEntry((reason) => foldLedger.teardown(reason), `scope-units:${kind}`);

  const materialized = new Map<number, () => void | Promise<void>>();

  const materialize = (record: StoredRecord): void => {
    const recipe = record.value as ServiceRecipe;
    const name = record.providerName;
    const unitLedger = new Ledger(`scope-units:${kind}:${name}`);
    try {
      if (isClassRecipe(recipe)) {
        const instance = host.constructService(recipe, undefined) as Partial<IDisposable>;
        unitLedger.register(() => {
          return instance.dispose?.();
        }, `unit:${name}`);
      } else {
        const facade = new FiberRuntime(
          host,
          unitLedger,
          name,
          undefined,
          undefined,
          new Set(recipe.inject ?? []),
          undefined,
        );
        const out =
          typeof recipe === 'function'
            ? recipe(facade, undefined)
            : recipe.apply(facade, undefined);
        unitLedger.effect((() => out) as EffectBody, `effect:${name}`);
      }
    } catch (error) {
      void unitLedger.teardown('unload');
      onUnexpectedError(error);
      return;
    }

    let retracted = false;
    let providerEntry: LedgerEntry | undefined;
    const retract = (): void | Promise<void> => {
      if (retracted) {
        return undefined;
      }
      retracted = true;
      providerEntry?.release();
      providerEntry = undefined;
      materialized.delete(record.id);
      return unitLedger.teardown('unload');
    };
    if (!record.providerBook.isActive) {
      void retract();
      return;
    }
    providerEntry = record.providerBook.register(() => {
      void retract();
    }, `scope-units:${kind}`);
    foldLedger.register(() => {
      return retract();
    }, `record:${name}`);
    materialized.set(record.id, retract);
  };

  const reconcile = (): void => {
    if (!foldLedger.isActive) {
      return;
    }
    const records = container.collectionStore.storedRecordsFor(token, container);
    const seen = new Set<number>();
    for (const record of records) {
      seen.add(record.id);
      if (!materialized.has(record.id)) {
        materialize(record);
      }
    }
    for (const [id, retract] of Array.from(materialized)) {
      if (!seen.has(id)) {
        void retract();
      }
    }
  };

  const subscription = view.onDidChange(() => {
    reconcile();
  });
  foldLedger.register(() => {
    subscription.dispose();
  }, 'view-subscription');
  reconcile();
}
