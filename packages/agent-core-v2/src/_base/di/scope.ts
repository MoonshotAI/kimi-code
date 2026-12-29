import { BugIndicatingError } from '../errors/errors';
import { Ledger, type LedgerEntry } from '../lifecycle/ledger';
import { SyncDescriptor } from './descriptors';
import {
    ScopeActivation,
    type IInstantiationService,
    type ProvideAllEntry,
    type ServiceIdentifier,
    type ServicesAccessor,
} from './instantiation';
import { InstantiationService } from './instantiationService';
import { DisposableStore, type IDisposable } from './lifecycle';
import { watchScopeUnits } from './scopeUnits';
import { ServiceCollection } from './serviceCollection';

export { ScopeActivation };

export type ScopeKind = string;

let _scopeTopology: readonly string[] | undefined;

export function setScopeTopology(kinds: readonly string[]): void {
  if (_scopeTopology === undefined) {
    _scopeTopology = [...kinds];
    return;
  }
  if (
    _scopeTopology.length === kinds.length &&
    _scopeTopology.every((kind, index) => kind === kinds[index])
  ) {
    return;
  }
  throw new BugIndicatingError(
    `scope topology already declared as [${_scopeTopology.join(', ')}]; cannot redeclare as [${kinds.join(', ')}]`,
  );
}

export interface ScopedEntry {
  readonly scope: ScopeKind;
  readonly id: ServiceIdentifier<unknown>;
  readonly descriptor: SyncDescriptor<unknown>;
  readonly domain: string;
  readonly activation: ScopeActivation;
}

export type ScopedServiceAdder = <T>(
  id: ServiceIdentifier<T>,
  ctorOrDescriptor: (new (...args: any[]) => T) | SyncDescriptor<T>,
  activation?: ScopeActivation,
  domain?: string,
) => void;

export type ScopedServices = (add: ScopedServiceAdder) => void;

export function collectScopedServices(
  scope: ScopeKind,
  services?: ScopedServices,
): readonly ScopedEntry[] {
  if (services === undefined) {
    return [];
  }
  const entries: ScopedEntry[] = [];
  const indexes = new Map<ServiceIdentifier<unknown>, number>();
  services((id, ctorOrDescriptor, activation = ScopeActivation.OnScopeCreated, domain = 'unknown') => {
    const key = id as ServiceIdentifier<unknown>;
    const existing = indexes.get(key);
    if (existing !== undefined) {
      throw new BugIndicatingError(
        `duplicate scoped service registration for '${String(id)}' in scope '${scope}' (registered domain '${entries[existing]?.domain}', attempted domain '${domain}')`,
      );
    }
    indexes.set(key, entries.length);
    const descriptor = (
      ctorOrDescriptor instanceof SyncDescriptor
        ? ctorOrDescriptor
        : new SyncDescriptor(ctorOrDescriptor)
    ) as SyncDescriptor<unknown>;
    entries.push({
      scope,
      id: key,
      descriptor,
      domain,
      activation,
    });
  });
  return entries;
}

export type ScopeSeed = ReadonlyArray<
  readonly [ServiceIdentifier<any>, unknown]
>;

export interface ScopeOptions {
  readonly id?: string;
  readonly seeds?: ScopeSeed;
  readonly services?: ScopedServices;
  readonly servicesByScope?: Readonly<Partial<Record<ScopeKind, ScopedServices>>>;
  readonly configureContainer?: (container: InstantiationService) => void;
}

export interface IScopeHandle<K extends ScopeKind = ScopeKind> {
  readonly id: string;
  readonly kind: K;
  readonly accessor: ServicesAccessor;
  dispose(): void | Promise<void>;
}

export type IAppScopeHandle = IScopeHandle<'app'>;
export type ISessionScopeHandle = IScopeHandle<'session'>;
export type IAgentScopeHandle = IScopeHandle<'agent'>;

function buildCollection(seeds?: ScopeSeed): ServiceCollection {
  const collection = new ServiceCollection();
  if (seeds) {
    for (const [id, value] of seeds) {
      collection.set(id, value);
    }
  }
  return collection;
}

function provideScopeServices(
  instantiation: InstantiationService,
  kind: ScopeKind,
  collection: ServiceCollection,
  services?: ScopedServices,
): void {
  const entries: ProvideAllEntry[] = [];
  const effective = services ?? instantiation.scopedServicesFor(kind);
  for (const entry of collectScopedServices(kind, effective)) {
    if (collection.get(entry.id) !== undefined) {
      continue;
    }
    entries.push({
      id: entry.id,
      descriptor: entry.descriptor,
      options: {
        activation: entry.activation === ScopeActivation.OnDemand ? 'ondemand' : 'eager',
      },
    });
  }
  instantiation.provideAll(entries);
}

export function createScopedChildHandle(
  parent: IInstantiationService,
  kind: ScopeKind,
  id: string,
  options: ScopeOptions = {},
): IScopeHandle {
  const collection = buildCollection(options.seeds);
  const child = parent.createChild(collection);
  (child as InstantiationService).debugLabel = id;
  if (options.servicesByScope !== undefined) {
    (child as InstantiationService).setScopedServices(options.servicesByScope);
  }
  const engine = (child as InstantiationService).cascade;
  engine.suspendActivation();
  try {
    watchScopeUnits(child as InstantiationService, kind);
    provideScopeServices(child as InstantiationService, kind, collection, options.services);
    options.configureContainer?.(child as InstantiationService);
  } catch (error) {
    child.dispose();
    throw error;
  } finally {
    engine.resumeActivation();
  }
  const accessor: ServicesAccessor = {
    get: <T>(serviceId: ServiceIdentifier<T>): T =>
      child.invokeFunction((a) => a.get(serviceId)),
  };
  return { id, kind, accessor, dispose: () => child.disposeAsync() };
}

export class Scope implements IDisposable {
  readonly children = new Map<string, Scope>();
  readonly accessor: ServicesAccessor;

  private readonly _store = new DisposableStore();
  private readonly _ledger: Ledger;
  private _ledgerEntry: LedgerEntry | undefined;
  private _disposed = false;

  private constructor(
    readonly id: string,
    readonly kind: ScopeKind,
    readonly instantiation: IInstantiationService,
    private readonly _parent?: Scope,
  ) {
    this._ledger = new Ledger(`scope:${id}`);
    this._ledger.register(() => {
      this.instantiation.dispose();
    }, 'instantiation');
    this._ledger.register(() => {
      this._store.dispose();
    }, 'store');
    this.accessor = {
      get: <T>(serviceId: ServiceIdentifier<T>): T =>
        instantiation.invokeFunction((a) => a.get(serviceId)),
    };
  }

  get ledger(): Ledger {
    return this._ledger;
  }

  static createApp(options: ScopeOptions = {}): Scope {
    const kind: ScopeKind = 'app';
    const collection = buildCollection(options.seeds);
    const instantiation = new InstantiationService(collection, true);
    instantiation.debugLabel = options.id ?? 'app';
    if (options.servicesByScope !== undefined) {
      instantiation.setScopedServices(options.servicesByScope);
    }
    instantiation.cascade.suspendActivation();
    try {
      watchScopeUnits(instantiation, kind);
      provideScopeServices(instantiation, kind, collection, options.services);
      options.configureContainer?.(instantiation);
    } catch (error) {
      instantiation.dispose();
      throw error;
    } finally {
      instantiation.cascade.resumeActivation();
    }
    return new Scope(options.id ?? 'app', kind, instantiation);
  }

  private _assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error(`Scope '${this.id}' has been disposed`);
    }
  }

  createChild(kind: ScopeKind, id: string, options: ScopeOptions = {}): Scope {
    this._assertNotDisposed();
    if (_scopeTopology !== undefined) {
      const parentIndex = _scopeTopology.indexOf(this.kind);
      const childIndex = _scopeTopology.indexOf(kind);
      if (parentIndex === -1 || childIndex === -1 || childIndex <= parentIndex) {
        throw new Error(
          `child scope kind '${kind}' must be greater than parent kind '${this.kind}' in the declared scope topology`,
        );
      }
    }
    if (this.children.has(id)) {
      throw new Error(`Scope '${this.id}' already has a child with id '${id}'`);
    }
    const collection = buildCollection(options.seeds);
    const childInstantiation = this.instantiation.createChild(collection);
    (childInstantiation as InstantiationService).debugLabel = id;
    if (options.servicesByScope !== undefined) {
      (childInstantiation as InstantiationService).setScopedServices(options.servicesByScope);
    }
    const engine = (childInstantiation as InstantiationService).cascade;
    engine.suspendActivation();
    try {
      watchScopeUnits(childInstantiation as InstantiationService, kind);
      provideScopeServices(childInstantiation as InstantiationService, kind, collection, options.services);
      options.configureContainer?.(childInstantiation as InstantiationService);
    } catch (error) {
      childInstantiation.dispose();
      throw error;
    } finally {
      engine.resumeActivation();
    }
    const child = new Scope(id, kind, childInstantiation, this);
    this.children.set(id, child);
    child._ledgerEntry = this._ledger.register(() => {
      child.dispose();
    }, `scope:${id}`);
    return child;
  }

  toHandle(): IScopeHandle {
    return { id: this.id, kind: this.kind, accessor: this.accessor, dispose: () => this.dispose() };
  }

  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;

    this._ledgerEntry?.release();
    this._ledgerEntry = undefined;
    try {
      void this._ledger.teardown('scope-close');
    } finally {
      this.children.clear();
      if (this._parent) {
        this._parent.children.delete(this.id);
      }
    }
  }
}

export function createAppScope(options: ScopeOptions = {}): Scope {
  return Scope.createApp(options);
}
