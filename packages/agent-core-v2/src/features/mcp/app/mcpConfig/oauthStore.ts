import { mkdir, writeFile } from 'node:fs/promises';

import { dirname } from 'pathe';
import lockfile from 'proper-lockfile';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { McpOAuthStore } from '#/mcpCore/oauth/store';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

export interface IMcpOAuthStore extends McpOAuthStore {
  readonly _serviceBrand: undefined;
}

export const IMcpOAuthStore: ServiceIdentifier<IMcpOAuthStore> =
  createDecorator<IMcpOAuthStore>('mcpOAuthStore');

const CREDENTIALS_SCOPE = 'credentials/mcp';
const LOCK_SCOPE = 'oauth';

export function createMcpOAuthStore(docs: IAtomicDocumentStore): McpOAuthStore {
  return {
    async read<T>(key: string): Promise<T | undefined> {
      try {
        return await docs.get<T>(CREDENTIALS_SCOPE, key);
      } catch {
        return undefined;
      }
    },
    write(key, data) {
      return docs.set(CREDENTIALS_SCOPE, key, data);
    },
    remove(key) {
      return docs.delete(CREDENTIALS_SCOPE, key);
    },
    list(prefix) {
      return docs.list(CREDENTIALS_SCOPE, prefix);
    },
  };
}

export class McpOAuthStoreAdapter implements IMcpOAuthStore {
  declare readonly _serviceBrand: undefined;

  private readonly delegate: McpOAuthStore;

  constructor(
    @IAtomicDocumentStore docs: IAtomicDocumentStore,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
  ) {
    this.delegate = createMcpOAuthStore(docs);
  }

  read<T>(key: string): Promise<T | undefined> {
    return this.delegate.read<T>(key);
  }

  write(key: string, data: unknown): Promise<void> {
    return this.delegate.write(key, data);
  }

  remove(key: string): Promise<void> {
    return this.delegate.remove(key);
  }

  list(prefix?: string): Promise<readonly string[]> {
    return this.delegate.list(prefix);
  }

  async acquireLock(key: string): Promise<() => Promise<void>> {
    const target = this.storage.pathFor(LOCK_SCOPE, `mcp-${key}`);
    if (target === undefined) return async () => {};
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, '', { flag: 'a' });
    const release = await lockfile.lock(target, {
      retries: { retries: 600, factor: 1, minTimeout: 100, maxTimeout: 100 },
      stale: 5_000,
      realpath: false,
      onCompromised: () => {},
    });
    return () => release().catch(() => {});
  }
}
