import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import {
  ISessionSnapshotService,
  type InitializedSnapshotValue,
  type SessionSnapshot,
  type SessionSnapshotKey,
} from './sessionSnapshot';

export class SessionSnapshotService extends Disposable implements ISessionSnapshotService {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;

  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    @ISessionMetadata private readonly metadata: ISessionMetadata,
  ) {
    super();
    this._register({
      dispose: () => {
        this.disposed = true;
      },
    });
    this.ready = this.metadata.ready;
  }

  async get<K extends SessionSnapshotKey>(key: K): Promise<SessionSnapshot[K]> {
    await this.ready;
    const snapshot = (await this.metadata.read()).snapshot;
    return snapshot?.[key];
  }

  initializeOnce<K extends SessionSnapshotKey>(
    key: K,
    initializer: () => Promise<InitializedSnapshotValue<K>>,
  ): Promise<InitializedSnapshotValue<K>> {
    const run = this.queue.then(() => this.doInitializeOnce(key, initializer));
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async doInitializeOnce<K extends SessionSnapshotKey>(
    key: K,
    initializer: () => Promise<InitializedSnapshotValue<K>>,
  ): Promise<InitializedSnapshotValue<K>> {
    await this.ready;
    const existing = (await this.metadata.read()).snapshot;
    if (existing !== undefined && Object.hasOwn(existing, key) && existing[key] !== undefined) {
      return existing[key] as InitializedSnapshotValue<K>;
    }
    const value = await initializer();
    if (this.disposed) return value;
    const latest = (await this.metadata.read()).snapshot;
    if (latest !== undefined && Object.hasOwn(latest, key) && latest[key] !== undefined) {
      return latest[key] as InitializedSnapshotValue<K>;
    }
    const snapshot = { ...latest, [key]: value };
    await this.metadata.update({ snapshot }, { touchUpdatedAt: false });
    return value;
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionSnapshotService,
  SessionSnapshotService,
  ScopeActivation.OnScopeCreated,
  'sessionSnapshot',
);
