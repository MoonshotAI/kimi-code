import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { FileErrors, IFileService } from '#/app/file/fileService';
import { FileServiceImpl } from '#/app/file/fileServiceImpl';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

function readable(data: string | Buffer): Readable {
  return Readable.from([typeof data === 'string' ? Buffer.from(data) : data]);
}

const textEncoder = new TextEncoder();

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}

describe('FileServiceImpl', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let backend: InMemoryStorageService;

  beforeEach(() => {
    disposables = new DisposableStore();
    backend = new InMemoryStorageService();
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, backend);
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
  });

  afterEach(() => disposables.dispose());

  function store(): IFileService {
    return ix.get(IFileService);
  }

  it('saves a file and reads its bytes back', async () => {
    const meta = await store().save(readable('hello world'), 'hello.txt', {
      mimeType: 'text/plain',
    });

    expect(meta.name).toBe('hello.txt');
    expect(meta.media_type).toBe('text/plain');
    expect(meta.size).toBe(Buffer.byteLength('hello world'));
    expect(meta.id.startsWith('f_')).toBe(true);

    const { meta: got, stream } = await store().get(meta.id);
    expect(got).toEqual(meta);
    expect((await readAll(stream())).toString()).toBe('hello world');
  });

  it('honors the name override and records expires_at', async () => {
    const meta = await store().save(readable('data'), 'original.bin', {
      name: 'renamed.bin',
      mimeType: 'application/octet-stream',
      expiresInSec: 60,
    });

    expect(meta.name).toBe('renamed.bin');
    expect(meta.expires_at).toBeDefined();
    expect(Date.parse(meta.expires_at!)).toBeGreaterThan(Date.parse(meta.created_at));
  });

  it('removes an expired staging upload on access', async () => {
    const meta = await store().save(readable('temporary'), 'temporary.bin', {
      expiresInSec: -1,
    });

    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    expect(await backend.list('files')).not.toContain(meta.id);
  });

  it('prunes expired uploads while loading a persisted index', async () => {
    const expired = await store().save(readable('old'), 'old.bin', { expiresInSec: 60 });
    const fresh = await store().save(readable('new'), 'new.bin');
    const rawIndex = await backend.read('file', 'index.json');
    const index = JSON.parse(new TextDecoder().decode(rawIndex)) as {
      files: Array<{ id: string; expires_at?: string }>;
    };
    index.files.find((file) => file.id === expired.id)!.expires_at = new Date(0).toISOString();
    await backend.write('file', 'index.json', textEncoder.encode(JSON.stringify(index)));

    const ix2 = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, backend);
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
    const reloaded = ix2.get(IFileService);

    await expect(reloaded.get(expired.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(reloaded.get(fresh.id)).resolves.toMatchObject({ meta: { id: fresh.id } });
    expect(await backend.list('files')).not.toContain(expired.id);
  });

  it('throws file.not_found for an unknown id on get', async () => {
    await expect(store().get('f_does_not_exist')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('deletes a file and then reports not found', async () => {
    const meta = await store().save(readable('bye'), 'bye.txt');
    await store().delete(meta.id);

    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('throws file.not_found when deleting an unknown id', async () => {
    await expect(store().delete('f_missing')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('treats traversal-looking file ids as not found', async () => {
    await expect(store().get('f_../outside')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().delete('f_../outside')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('streams a multi-chunk upload and records the total size', async () => {
    const chunks = [Buffer.from('aaa'), Buffer.from('bbbb'), Buffer.from('cc')];
    const meta = await store().save(Readable.from(chunks), 'chunked.bin');

    expect(meta.size).toBe(9);
    const { stream } = await store().get(meta.id);
    expect((await readAll(stream())).toString()).toBe('aaabbbbcc');
  });

  it('keeps concurrent uploads visible in the persisted index', async () => {
    const metas = await Promise.all([
      store().save(readable('first'), 'first.txt'),
      store().save(readable('second'), 'second.txt'),
    ]);

    const ix2 = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, backend);
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
    const reloaded = ix2.get(IFileService);
    for (const meta of metas) {
      await expect(reloaded.get(meta.id)).resolves.toMatchObject({ meta: { id: meta.id } });
    }
  });

  it('cleans up the blob when the source stream fails mid-upload', async () => {
    const failing = Readable.from(
      (async function* () {
        yield Buffer.from('partial');
        throw new Error('source exploded');
      })(),
    );

    await expect(store().save(failing, 'broken.bin')).rejects.toThrow('source exploded');
    expect(await backend.list('files')).toHaveLength(0);
  });

  it('prunes the index when the backing blob is missing', async () => {
    const meta = await store().save(readable('payload'), 'p.txt');
    await (backend as IFileSystemStorageService).delete('files', meta.id);

    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('persists the index across instances sharing the backend', async () => {
    const meta = await store().save(readable('durable'), 'durable.txt');

    const ix2 = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, backend);
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
    const reloaded = ix2.get(IFileService);
    const { meta: got, stream } = await reloaded.get(meta.id);
    expect(got.id).toBe(meta.id);
    expect((await readAll(stream())).toString()).toBe('durable');
  });

  it('opens ranged streams when the storage backend is file-backed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-file-service-'));
    try {
      const ix2 = createServices(disposables, {
        additionalServices: (reg) => {
          reg.defineInstance(IFileSystemStorageService, new FileStorageService(dir));
          reg.define(IBlobStore, BlobStoreService);
          reg.define(IFileService, FileServiceImpl);
        },
      });
      const service = ix2.get(IFileService);

      const meta = await service.save(readable('local bytes'), 'local.txt');
      const got = await service.get(meta.id);

      expect((await readAll(got.stream())).toString()).toBe('local bytes');
      expect((await readAll(got.stream({ start: 6, end: 10 }))).toString()).toBe('bytes');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('skips invalid persisted index entries when loading the index', async () => {
    await backend.write('files', 'f_valid', Buffer.from('ok'));
    await backend.write('files', 'f_invalid', Buffer.from('bad'));
    await backend.write(
      'file',
      'index.json',
      textEncoder.encode(
        JSON.stringify({
          version: 1,
          files: [
            {
              id: 'f_valid',
              name: 'valid.txt',
              media_type: 'text/plain',
              size: 2,
              created_at: new Date(0).toISOString(),
            },
            {
              id: 'f_../outside',
              name: 'outside.txt',
              media_type: 'text/plain',
              size: 3,
              created_at: new Date(0).toISOString(),
            },
            { id: 'f_invalid' },
          ],
        }),
      ),
    );

    const { meta, stream } = await store().get('f_valid');
    expect(meta.name).toBe('valid.txt');
    expect((await readAll(stream())).toString()).toBe('ok');
    await expect(store().get('f_invalid')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().get('f_../outside')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('treats an unparsable expires_at as expired', async () => {
    await backend.write('files', 'f_bad_expiry', Buffer.from('payload'));
    await backend.write(
      'file',
      'index.json',
      textEncoder.encode(
        JSON.stringify({
          version: 1,
          files: [
            {
              id: 'f_bad_expiry',
              name: 'bad.bin',
              media_type: 'application/octet-stream',
              size: 7,
              created_at: new Date(0).toISOString(),
              expires_at: 'not-a-date',
            },
          ],
        }),
      ),
    );

    await expect(store().get('f_bad_expiry')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    expect(await backend.list('files')).not.toContain('f_bad_expiry');
  });

  it('backs up a corrupted index, rebuilds it and removes the orphaned blobs', async () => {
    await backend.write('files', 'f_orphan', Buffer.from('orphan'));
    await backend.write('file', 'index.json', textEncoder.encode('{"version":1,"files":['));

    await expect(store().get('f_orphan')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    expect(await backend.list('files')).toHaveLength(0);
    const indexKeys = await backend.list('file');
    expect(indexKeys.some((key) => key.startsWith('index.json.corrupt-'))).toBe(true);
    const rebuilt = await backend.read('file', 'index.json');
    expect(JSON.parse(new TextDecoder().decode(rebuilt))).toEqual({ version: 1, files: [] });
  });
});
