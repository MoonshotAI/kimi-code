import { describe, expect, it, spyOn } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

const V1 = ['[alphaone]', 'value = 1', '', '[betatwo]', 'value = 2', ''].join('\n');
const V2 = ['[alphaone]', 'value = 1', '', '[betatwo]', 'value = 99', ''].join('\n');

function sectionSchema(): { parse: (value: unknown) => Record<string, unknown> } {
  return {
    parse: (value: unknown) =>
      typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {},
  };
}

describe('ConfigService persist reads the document once', () => {
  it('keeps the decoded value and the raw text from one read so a concurrent write cannot force a full overwrite', async () => {
    const disposables = new DisposableStore();
    const ix = disposables.add(new TestInstantiationService());
    const storage = new InMemoryStorageService();
    await storage.write('', 'config.toml', new TextEncoder().encode(V1));
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-cfg-single-read'));
    ix.stub(IFileSystemStorageService, storage);
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    const registry = ix.get(IConfigRegistry);
    registry.registerSection('alphaone', sectionSchema());
    registry.registerSection('betatwo', sectionSchema());
    const config = ix.get(IConfigService);
    await config.ready;
    const store = ix.get(IAtomicTomlDocumentStore);
    const setSpy = spyOn(store, 'set');
    const setTextSpy = spyOn(store, 'setText');

    const originalRead = storage.read.bind(storage);
    let reads = 0;
    storage.read = (async (scope: string, key: string) => {
      reads += 1;
      if (key !== 'config.toml') return originalRead(scope, key);
      return new TextEncoder().encode(reads === 1 ? V1 : V2);
    }) as typeof storage.read;

    await config.replace('alphaone', { value: 10 });

    expect(reads).toBe(1);
    expect(setSpy).not.toHaveBeenCalled();
    expect(setTextSpy).toHaveBeenCalledTimes(1);
    const written = new TextDecoder().decode(await originalRead('', 'config.toml'));
    expect(written).toContain('value = 10');
    expect(written).toContain('value = 2');

    disposables.dispose();
  });
});
