import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface SessionSnapshot {
  readonly organizationInstructions?: string | null;
}

export type SessionSnapshotKey = keyof SessionSnapshot;

export type InitializedSnapshotValue<K extends SessionSnapshotKey> =
  Exclude<SessionSnapshot[K], undefined>;

export interface ISessionSnapshotService {
  readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;

  get<K extends SessionSnapshotKey>(key: K): Promise<SessionSnapshot[K]>;

  initializeOnce<K extends SessionSnapshotKey>(
    key: K,
    initializer: () => Promise<InitializedSnapshotValue<K>>,
  ): Promise<InitializedSnapshotValue<K>>;
}

export const ISessionSnapshotService: ServiceIdentifier<ISessionSnapshotService> =
  createDecorator<ISessionSnapshotService>('sessionSnapshotService');
