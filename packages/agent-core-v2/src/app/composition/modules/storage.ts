import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/scope';
import type { CompositionModule } from '#/app/composition/module';
import { ISessionIndex, ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { SessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { FileSessionIndex } from '#/app/sessionIndex/sessionIndexService';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { JsonAtomicDocumentStore, TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { SqliteQueryStore } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore, IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { IQueryStore } from '#/persistence/interface/queryStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

export interface StorageModuleOptions {
  readonly homeDir: string;
}

export function storageModule(options: StorageModuleOptions): CompositionModule {
  return {
    name: 'storage',
    app: (add) => {
      add(
        IFileSystemStorageService,
        new SyncDescriptor(FileStorageService, [options.homeDir, 0o700, 0o600]),
        ScopeActivation.OnDemand,
        'storage',
      );
      add(ISessionIndex, FileSessionIndex, ScopeActivation.OnScopeCreated, 'sessionIndex');
      add(ISessionIndexMirror, SessionIndexMirror, ScopeActivation.OnScopeCreated, 'sessionIndex');
      add(IAppendLogStore, AppendLogStore, ScopeActivation.OnScopeCreated, 'storage');
      add(ISessionLockService, SessionLockService, ScopeActivation.OnScopeCreated, 'storage');
      add(IAtomicDocumentStore, JsonAtomicDocumentStore, ScopeActivation.OnScopeCreated, 'storage');
      add(IAtomicTomlDocumentStore, TomlAtomicDocumentStore, ScopeActivation.OnScopeCreated, 'storage');
      add(IBlobStore, BlobStoreService, ScopeActivation.OnScopeCreated, 'blobStore');
      add(IQueryStore, SqliteQueryStore, ScopeActivation.OnScopeCreated, 'storage');
    },
  };
}
