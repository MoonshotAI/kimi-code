import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';

import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import {
  IAtomicDocumentStore,
  IAtomicTomlDocumentStore,
  type DocumentCodec,
  type TomlDocumentSnapshot,
} from '#/persistence/interface/atomicDocumentStore';
import {
  IFileSystemStorageService,
  StorageError,
  StorageErrors,
} from '#/persistence/interface/storage';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const jsonDocumentCodec: DocumentCodec = {
  format: 'json',
  encode(value: unknown): Uint8Array {
    return textEncoder.encode(JSON.stringify(value));
  },
  decode(bytes: Uint8Array): unknown {
    return JSON.parse(textDecoder.decode(bytes));
  },
};

export const tomlDocumentCodec: DocumentCodec = {
  format: 'toml',
  encode(value: unknown): Uint8Array {
    return textEncoder.encode(`${stringifyToml(value as Record<string, unknown>)}\n`);
  },
  decode(bytes: Uint8Array): unknown {
    const text = textDecoder.decode(bytes);
    if (text.trim().length === 0) return {};
    return parseToml(text);
  },
};

class AtomicDocumentStoreBase implements IAtomicDocumentStore {
  declare readonly _serviceBrand: undefined;

  constructor(
    protected readonly storage: IFileSystemStorageService,
    private readonly codec: DocumentCodec,
  ) {}

  async get<T>(scope: string, key: string): Promise<T | undefined> {
    const bytes = await this.storage.read(scope, key);
    if (bytes === undefined) return undefined;
    try {
      return this.codec.decode(bytes) as T;
    } catch (error) {
      throw new StorageError(
        StorageErrors.codes.STORAGE_DECODE_FAILED,
        `failed to decode ${scope}/${key} as ${this.codec.format}`,
        {
          details: { scope, key, format: this.codec.format },
          cause: error,
        },
      );
    }
  }

  async set<T>(scope: string, key: string, value: T): Promise<void> {
    await this.storage.write(scope, key, this.codec.encode(value), { atomic: true });
  }

  async delete(scope: string, key: string): Promise<void> {
    await this.storage.delete(scope, key);
  }

  async list(scope: string, prefix?: string): Promise<readonly string[]> {
    return this.storage.list(scope, prefix);
  }

  acquire(_scope: string, _key: string): IDisposable {
    return toDisposable(() => {});
  }
}

export class JsonAtomicDocumentStore extends AtomicDocumentStoreBase {
  constructor(@IFileSystemStorageService storage: IFileSystemStorageService) {
    super(storage, jsonDocumentCodec);
  }
}

export class TomlAtomicDocumentStore
  extends AtomicDocumentStoreBase
  implements IAtomicTomlDocumentStore
{
  constructor(@IFileSystemStorageService storage: IFileSystemStorageService) {
    super(storage, tomlDocumentCodec);
  }

  async getText(scope: string, key: string): Promise<string | undefined> {
    const bytes = await this.storage.read(scope, key);
    return bytes === undefined ? undefined : textDecoder.decode(bytes);
  }

  async getWithText(scope: string, key: string): Promise<TomlDocumentSnapshot | undefined> {
    const bytes = await this.storage.read(scope, key);
    if (bytes === undefined) return undefined;
    const text = textDecoder.decode(bytes);
    try {
      return { value: tomlDocumentCodec.decode(bytes), text };
    } catch (error) {
      throw new StorageError(
        StorageErrors.codes.STORAGE_DECODE_FAILED,
        `failed to decode ${scope}/${key} as ${tomlDocumentCodec.format}`,
        {
          details: { scope, key, format: tomlDocumentCodec.format },
          cause: error,
        },
      );
    }
  }

  async setText(scope: string, key: string, text: string): Promise<void> {
    await this.storage.write(scope, key, textEncoder.encode(text), { atomic: true });
  }
}

registerScopedService(
  LifecycleScope.App,
  IAtomicDocumentStore,
  JsonAtomicDocumentStore,
  ScopeActivation.OnScopeCreated,
  'storage',
);

registerScopedService(
  LifecycleScope.App,
  IAtomicTomlDocumentStore,
  TomlAtomicDocumentStore,
  ScopeActivation.OnScopeCreated,
  'storage',
);
