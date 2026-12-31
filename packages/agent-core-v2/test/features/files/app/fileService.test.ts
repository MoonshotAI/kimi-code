import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { FileErrors, IFileService, type FileMeta } from '#/features/files/app/fileService';
import { FileServiceImpl } from '#/features/files/app/fileServiceImpl';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';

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

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    disposables.dispose();
  });

  function store(): IFileService {
    return ix.get(IFileService);
  }

  function newStore(): IFileService {
    const scope = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, backend);
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
    return scope.get(IFileService);
  }

  function openDiskStore(dir: string): IFileService {
    const scope = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IFileSystemStorageService, new FileStorageService(dir, 0o700, 0o600));
        reg.define(IBlobStore, BlobStoreService);
        reg.define(IFileService, FileServiceImpl);
      },
    });
    return scope.get(IFileService);
  }

  function legacyMeta(id: string, overrides: Partial<FileMeta> = {}): FileMeta {
    return {
      id,
      name: `${id}.bin`,
      media_type: 'application/octet-stream',
      size: 4,
      created_at: new Date(1_700_000_000_000).toISOString(),
      ...overrides,
    };
  }

  async function seedLegacyEntry(meta: FileMeta, content: string): Promise<void> {
    await backend.write('files', meta.id, Buffer.from(content));
    const raw = await backend.read('file', 'index.json');
    const files: FileMeta[] = [];
    if (raw !== undefined) {
      const parsed = JSON.parse(new TextDecoder().decode(raw)) as { files?: FileMeta[] };
      if (Array.isArray(parsed.files)) files.push(...parsed.files);
    }
    files.push(meta);
    await backend.write(
      'file',
      'index.json',
      textEncoder.encode(JSON.stringify({ version: 1, files })),
    );
  }

  async function expectBytes(fileId: string, expected: string | Buffer): Promise<void> {
    const got = await store().get(fileId);
    expect((await readAll(got.stream())).toString()).toBe(expected.toString());
  }

  it('stores one JSON-header blob at files/<fileId> and reads its bytes and metadata back', async () => {
    const meta = await store().save(readable('hello world'), 'hello.txt', {
      mimeType: 'text/plain',
    });

    expect(meta.name).toBe('hello.txt');
    expect(meta.media_type).toBe('text/plain');
    expect(meta.size).toBe(Buffer.byteLength('hello world'));
    expect(meta.id.startsWith('f_')).toBe(true);
    expect(meta.expires_at).toBeUndefined();

    expect(await backend.list('files')).toEqual([meta.id]);
    expect(await backend.list('file')).toHaveLength(0);
    expect(await backend.read('file', 'index.json')).toBeUndefined();

    const raw = (await backend.read('files', meta.id))!;
    const newlineIndex = raw.indexOf(0x0a);
    expect(raw[0]).toBe(0x7b);
    expect(JSON.parse(Buffer.from(raw.subarray(0, newlineIndex)).toString('utf8'))).toEqual(meta);
    expect(Buffer.from(raw.subarray(newlineIndex + 1)).toString()).toBe('hello world');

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
    expect(Date.parse(meta.expires_at!) - Date.parse(meta.created_at)).toBe(60_000);
  });

  it('round-trips exact metadata for special characters, overrides and mime types', async () => {
    const cases: Array<{ filename: string; options?: { name?: string; mimeType?: string; expiresInSec?: number } }> = [
      { filename: '季度产品规划评审会议纪要汇总（定稿）& "v2" 100%.png', options: { mimeType: 'image/png' } },
      { filename: 'with spaces + plus - dash = eq;semi,comma #hash.txt' },
      { filename: 'with\nescaped-newline.txt' },
      { filename: '截图 📸 (1) [final].jpeg', options: { name: '重命名 预览图.jpg', mimeType: 'image/jpeg' } },
      {
        filename: 'report.bin',
        options: {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          expiresInSec: 3600,
        },
      },
    ];

    for (const item of cases) {
      const payload = `content-for-${item.filename}`;
      const saved = await store().save(readable(payload), item.filename, item.options);
      const got = await newStore().get(saved.id);
      expect(got.meta).toEqual(saved);
      expect(got.meta.name).toBe(item.options?.name ?? item.filename);
      expect(got.meta.media_type).toBe(item.options?.mimeType ?? 'application/octet-stream');
      expect((await readAll(got.stream())).toString()).toBe(payload);
    }
  });

  it('round-trips a 150-character Chinese file name and writes only files/<fileId> on disk', async () => {
    const stem = Array.from({ length: 150 }, (_, i) => '季度产品规划评审会议纪要汇总方案'[i % 14]).join('');
    const name = `${stem}.png`;
    expect(stem).toHaveLength(150);

    const dir = await mkdtemp(join(tmpdir(), 'kimi-file-long-name-'));
    try {
      const service = openDiskStore(dir);
      const tmpBefore = (await readdir(tmpdir())).filter((entry) => entry.startsWith('kimi-file-save-'));
      const meta = await service.save(readable('png-bytes'), name, { mimeType: 'image/png' });
      const second = await service.save(readable('second'), 'second.txt');

      expect((await readdir(join(dir, 'files'))).toSorted()).toEqual([meta.id, second.id].toSorted());
      expect(await readdir(join(dir, 'file')).catch(() => [])).toEqual([]);
      expect((await readdir(tmpdir())).filter((entry) => entry.startsWith('kimi-file-save-'))).toEqual(tmpBefore);

      const got = await openDiskStore(dir).get(meta.id);
      expect(got.meta).toEqual(meta);
      expect(got.meta.name).toBe(name);
      expect((await readAll(got.stream())).toString()).toBe('png-bytes');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('removes an expired staging upload on access', async () => {
    const meta = await store().save(readable('temporary'), 'temporary.bin', {
      expiresInSec: -1,
    });

    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    expect(await backend.list('files')).not.toContain(meta.id);
    expect(await backend.list('files')).toHaveLength(0);
  });

  it('removes an expired upload persisted by an earlier instance', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const writer = newStore();
    const expired = await writer.save(readable('old'), 'old.bin', { expiresInSec: 60 });
    const fresh = await writer.save(readable('new'), 'new.bin', { expiresInSec: 3600 });
    const durable = await writer.save(readable('durable'), 'durable.bin');

    vi.setSystemTime(t0 + 61_000);
    const reloaded = newStore();

    await expect(reloaded.get(expired.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(reloaded.get(fresh.id)).resolves.toMatchObject({ meta: fresh });
    await expect(reloaded.get(durable.id)).resolves.toMatchObject({ meta: durable });
    expect(await backend.list('files')).toHaveLength(2);
  });

  it('sweeps expired uploads when saving a new upload using only bounded header reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const expired = await store().save(readable('old'), 'old.bin', { expiresInSec: 60 });
    const fresh = await store().save(readable('fresh'), 'fresh.bin', { expiresInSec: 3600 });

    vi.setSystemTime(t0 + 61_000);
    const listSpy = vi.spyOn(BlobStoreService.prototype, 'list');
    const getStreamSpy = vi.spyOn(BlobStoreService.prototype, 'getStream');
    const getSpy = vi.spyOn(BlobStoreService.prototype, 'get');
    await newStore().save(readable('trigger'), 'trigger.txt');

    expect(listSpy).toHaveBeenCalledWith('files', 'f_');
    expect(getSpy).not.toHaveBeenCalled();
    for (const call of getStreamSpy.mock.calls) {
      expect(call[2]).toEqual({ start: 0, end: 8_191 });
    }
    const keys = await backend.list('files');
    expect(keys).not.toContain(expired.id);
    expect(keys).toContain(fresh.id);
    await expectBytes(fresh.id, 'fresh');
  });

  it('keeps alternating and concurrent uploads from two disk-backed processes readable after restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-file-shared-home-'));
    try {
      const writerA = openDiskStore(dir);
      const writerB = openDiskStore(dir);
      await expect(writerA.get('f_missing')).rejects.toMatchObject({
        code: FileErrors.codes.FILE_NOT_FOUND,
      });
      await expect(writerB.get('f_missing')).rejects.toMatchObject({
        code: FileErrors.codes.FILE_NOT_FOUND,
      });

      const expected = new Map<string, { content: string; meta: FileMeta }>();
      for (let round = 0; round < 4; round += 1) {
        const a = await writerA.save(readable(`from-a-${round}`), `a-${round}.txt`, { mimeType: 'text/plain' });
        expected.set(a.id, { content: `from-a-${round}`, meta: a });
        const b = await writerB.save(readable(`from-b-${round}`), `b-${round}.txt`, { mimeType: 'text/plain' });
        expected.set(b.id, { content: `from-b-${round}`, meta: b });
        const gotA = await writerA.get(b.id);
        expect((await readAll(gotA.stream())).toString()).toBe(`from-b-${round}`);
      }
      const burst = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          (index % 2 === 0 ? writerA : writerB).save(
            readable(`burst-${index}`),
            `burst-${index}.bin`,
          ),
        ),
      );
      for (const [index, meta] of burst.entries()) {
        expected.set(meta.id, { content: `burst-${index}`, meta });
      }

      const restarted = openDiskStore(dir);
      for (const [id, item] of expected) {
        const got = await restarted.get(id);
        expect(got.meta).toEqual(item.meta);
        expect((await readAll(got.stream())).toString()).toBe(item.content);
      }

      const filesOnDisk = await readdir(join(dir, 'files'));
      expect(filesOnDisk).toHaveLength(expected.size);
      expect(filesOnDisk.every((name) => expected.has(name))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sees uploads and deletions from another running instance without restarting', async () => {
    const reader = newStore();
    const writer = newStore();
    await expect(reader.get('f_not_yet_saved')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    const meta = await writer.save(readable('shared'), 'shared.txt');
    const got = await reader.get(meta.id);
    expect(got.meta).toEqual(meta);
    expect((await readAll(got.stream())).toString()).toBe('shared');

    await writer.delete(meta.id);
    await expect(reader.get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('falls back to a read-only legacy index.json and never modifies it on save, get, delete or prune', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_700_000_100_000;
    vi.setSystemTime(t0);

    await seedLegacyEntry(legacyMeta('f_legacy_keep'), 'keep');
    await seedLegacyEntry(legacyMeta('f_legacy_delete'), 'gone');
    await seedLegacyEntry(
      legacyMeta('f_legacy_expired', { expires_at: new Date(t0 - 10_000).toISOString() }),
      'old',
    );
    const before = (await backend.read('file', 'index.json'))!;

    const service = store();
    const keepGot = await service.get('f_legacy_keep');
    expect(keepGot.meta).toEqual(legacyMeta('f_legacy_keep'));
    expect((await readAll(keepGot.stream())).toString()).toBe('keep');

    await expect(service.get('f_legacy_expired')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    expect(await backend.read('files', 'f_legacy_expired')).toBeDefined();

    await service.delete('f_legacy_delete');
    await expect(service.get('f_legacy_delete')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(service.delete('f_legacy_missing')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    expect(await backend.read('files', 'f_legacy_delete')).toBeUndefined();

    const expiredNew = await service.save(readable('tmp'), 'tmp.bin', { expiresInSec: -1 });
    await expect(service.get(expiredNew.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    vi.setSystemTime(t0 + 120_000);
    const freshNew = await newStore().save(readable('fresh-new'), 'fresh-new.txt', { expiresInSec: 3600 });
    expect(freshNew.expires_at).toBeDefined();

    expect(await backend.read('file', 'index.json')).toEqual(before);
    const indexFiles = JSON.parse(new TextDecoder().decode(before)).files as FileMeta[];
    expect(indexFiles.map((entry) => entry.id)).not.toContain(freshNew.id);

    const stillKeep = await newStore().get('f_legacy_keep');
    expect((await readAll(stillKeep.stream())).toString()).toBe('keep');
    expect(await backend.read('files', 'f_legacy_expired')).toBeDefined();
    await expectBytes(freshNew.id, 'fresh-new');
  });

  it('reads the latest legacy index.json from disk on each lookup without caching it', async () => {
    await seedLegacyEntry(legacyMeta('f_legacy_first'), 'one');
    const service = store();
    await expect(service.get('f_legacy_late')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    await seedLegacyEntry(legacyMeta('f_legacy_late'), 'late');
    const afterWrite = await backend.read('file', 'index.json');
    const got = await service.get('f_legacy_late');
    expect((await readAll(got.stream())).toString()).toBe('late');
    expect(await backend.read('file', 'index.json')).toEqual(afterWrite);
  });

  it('skips invalid legacy index entries on fallback', async () => {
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
            { id: 'f_invalid' },
          ],
        }),
      ),
    );

    const got = await store().get('f_valid');
    expect(got.meta.name).toBe('valid.txt');
    expect((await readAll(got.stream())).toString()).toBe('ok');
    await expect(store().get('f_invalid')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('does not delete unexpired files when sweeps and concurrent lookups run across instances', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const expiredIds: string[] = [];
    const freshContent = new Map<string, string>();
    for (let i = 0; i < 6; i += 1) {
      const exp = await newStore().save(readable(`exp-${i}`), `exp-${i}.bin`, { expiresInSec: 30 });
      expiredIds.push(exp.id);
      const keep = await newStore().save(readable(`keep-${i}`), `keep-${i}.bin`, { expiresInSec: 3600 });
      freshContent.set(keep.id, `keep-${i}`);
      const durable = await newStore().save(readable(`durable-${i}`), `durable-${i}.bin`);
      freshContent.set(durable.id, `durable-${i}`);
    }
    await seedLegacyEntry(
      legacyMeta('f_legacy_exp_sweep', { expires_at: new Date(t0 - 1000).toISOString() }),
      'old',
    );
    await seedLegacyEntry(legacyMeta('f_legacy_keep_sweep'), 'keep-legacy');
    const legacyBefore = (await backend.read('file', 'index.json'))!;

    vi.setSystemTime(t0 + 60_000);
    const instances = [newStore(), newStore(), newStore()];
    const ops: Promise<unknown>[] = [];
    for (let round = 0; round < 3; round += 1) {
      const reader = instances[round]!;
      for (const [id, content] of freshContent) {
        ops.push(
          reader.get(id).then(async (res) => {
            expect(res.meta.id).toBe(id);
            expect((await readAll(res.stream())).toString()).toBe(content);
          }),
        );
      }
      for (const id of expiredIds) {
        ops.push(
          reader.get(id).then(
            () => expect.fail(`expected ${id} to be expired`),
            (error: unknown) => expect(error).toMatchObject({ code: FileErrors.codes.FILE_NOT_FOUND }),
          ),
        );
      }
      ops.push(instances[0]!.save(readable(`concurrent-${round}`), `c-${round}.txt`));
    }
    await Promise.all(ops);

    for (const [id, content] of freshContent) {
      await expectBytes(id, content);
      const got = await newStore().get(id);
      expect(got.meta.id).toBe(id);
    }
    expect(await backend.read('files', 'f_legacy_exp_sweep')).toBeDefined();
    expect(await backend.read('file', 'index.json')).toEqual(legacyBefore);
  });

  it('ignores .tmp. files and orphan blobs in the files directory during get, delete and prune', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = 1_700_000_000_000;
    vi.setSystemTime(t0);

    const good = await store().save(readable('good'), 'good.txt');
    const fakeFileId = 'f_11111111-2222-3333-4444-555555555555';
    const tmpDecoy = `${fakeFileId}.tmp.999.abcd1234`;
    const orphanId = 'f_orphan_blob';
    const strayFiles = [tmpDecoy, 'random-note.txt', orphanId];
    for (const key of strayFiles) {
      await backend.write('files', key, Buffer.from('decoy'));
    }

    vi.setSystemTime(t0 + 61_000);
    const service = newStore();
    await service.save(readable('sweep-trigger'), 's.txt');

    await expect(service.get(fakeFileId)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(service.delete(fakeFileId)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(service.get(orphanId)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(service.delete(orphanId)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    for (const key of strayFiles) {
      expect(await backend.read('files', key)).toBeDefined();
    }
    const got = await service.get(good.id);
    expect((await readAll(got.stream())).toString()).toBe('good');
  });

  it('handles corrupt, oversized or mismatched JSON headers without crashing or throwing raw parse errors', async () => {
    const ids = [
      'f_corrupt_no_newline',
      'f_corrupt_bad_json',
      'f_corrupt_id_mismatch',
      'f_corrupt_bad_shape',
      'f_corrupt_array',
    ];
    const otherMeta = legacyMeta('f_other_id');
    const payloads = [
      Buffer.concat([Buffer.from('{"id":'), Buffer.alloc(9_000, 0x20)]),
      Buffer.from('{"broken": json\npayload-bytes'),
      Buffer.from(`${JSON.stringify(otherMeta)}\npayload-bytes`),
      Buffer.from('{"id":"f_corrupt_bad_shape","name":123}\npayload-bytes'),
      Buffer.from('[1,2,3]\npayload-bytes'),
    ];
    for (const [index, id] of ids.entries()) {
      await backend.write('files', id, payloads[index]!);
    }

    for (const id of ids) {
      await expect(store().get(id)).rejects.toMatchObject({
        code: FileErrors.codes.FILE_NOT_FOUND,
      });
      await expect(store().delete(id)).rejects.toMatchObject({
        code: FileErrors.codes.FILE_NOT_FOUND,
      });
    }

    await store().save(readable('still-works'), 'ok.txt');
    for (const id of ids) {
      expect(await backend.read('files', id)).toBeDefined();
    }
  });

  it('falls back to legacy index.json without shifting payload bytes when the JSON header is corrupt', async () => {
    const meta = legacyMeta('f_legacy_corrupt_new', { size: 17 });
    await seedLegacyEntry(meta, 'raw-legacy-payload');
    const legacyBlob = Buffer.concat([Buffer.from('{bad header\n'), (await backend.read('files', meta.id))!]);
    await backend.write('files', meta.id, legacyBlob);

    const got = await store().get(meta.id);
    expect(got.meta).toEqual(meta);
    expect((await readAll(got.stream())).equals(legacyBlob)).toBe(true);
    expect((await readAll(got.stream({ start: 0, end: 2 }))).toString()).toBe('{ba');

    await store().delete(meta.id);
    expect(await backend.read('files', meta.id)).toBeUndefined();
  });

  it('never calls list during get or delete for either new-header or legacy files', async () => {
    const saved = await store().save(readable('fast-lookup-payload'), 'fast.bin', { mimeType: 'text/plain' });
    await seedLegacyEntry(legacyMeta('f_legacy_no_list', { size: 8 }), 'legacy-1');

    const listSpy = vi.spyOn(BlobStoreService.prototype, 'list');
    const reader = newStore();

    const got = await reader.get(saved.id);
    expect(got.meta).toEqual(saved);
    expect((await readAll(got.stream())).toString()).toBe('fast-lookup-payload');

    const legacyGot = await reader.get('f_legacy_no_list');
    expect((await readAll(legacyGot.stream())).toString()).toBe('legacy-1');

    await reader.delete(saved.id);
    await reader.delete('f_legacy_no_list');
    await expect(reader.get(saved.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    expect(listSpy).not.toHaveBeenCalled();
  });

  it('throws file.not_found for unknown, deleted or traversal-looking ids', async () => {
    await expect(store().get('f_does_not_exist')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().get('f_../outside')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().delete('f_../outside')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().delete('f_missing')).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });

    const meta = await store().save(readable('bye'), 'bye.txt');
    await store().delete(meta.id);
    await expect(store().get(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
    await expect(store().delete(meta.id)).rejects.toMatchObject({
      code: FileErrors.codes.FILE_NOT_FOUND,
    });
  });

  it('streams a multi-chunk upload and maps ranged reads past the header offset', async () => {
    const chunks = [Buffer.from('aaa'), Buffer.from('bbbb'), Buffer.from('cc')];
    const meta = await store().save(Readable.from(chunks), 'chunked.bin');

    expect(meta.size).toBe(9);
    const got = await store().get(meta.id);
    expect(got.meta).toEqual(meta);
    expect((await readAll(got.stream())).toString()).toBe('aaabbbbcc');
    expect((await readAll(got.stream({ start: 0, end: 0 }))).toString()).toBe('a');
    expect((await readAll(got.stream({ start: 3, end: 6 }))).toString()).toBe('bbbb');
    expect((await readAll(got.stream({ start: 3, end: 3 }))).toString()).toBe('b');
    expect((await readAll(got.stream({ start: 7, end: 999 }))).toString()).toBe('cc');
    expect((await readAll(got.stream({ start: 9, end: 20 }))).toString()).toBe('');
    expect((await readAll(got.stream({ start: -1, end: 2 }))).toString()).toBe('');
    expect((await readAll(got.stream({ start: 5, end: 4 }))).toString()).toBe('');

    const empty = await store().save(readable(Buffer.alloc(0)), 'empty.bin');
    expect(empty.size).toBe(0);
    const emptyGot = await newStore().get(empty.id);
    expect(emptyGot.meta).toEqual(empty);
    expect((await readAll(emptyGot.stream())).length).toBe(0);
    expect((await readAll(emptyGot.stream({ start: 0, end: 0 }))).length).toBe(0);

    const binary = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const binaryMeta = await store().save(Readable.from([binary]), 'all-bytes.bin');
    const binaryGot = await newStore().get(binaryMeta.id);
    expect((await readAll(binaryGot.stream())).equals(binary)).toBe(true);
    expect((await readAll(binaryGot.stream({ start: 10, end: 10 }))).equals(binary.subarray(10, 11))).toBe(true);
  });

  it('keeps concurrent uploads visible to a later instance', async () => {
    const metas = await Promise.all([
      store().save(readable('first'), 'first.txt'),
      store().save(readable('second'), 'second.txt'),
    ]);

    const reloaded = newStore();
    for (const meta of metas) {
      await expect(reloaded.get(meta.id)).resolves.toMatchObject({ meta });
    }
  });

  it('opens ranged streams when the storage backend is file-backed and leaves only final keys on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-file-service-'));
    try {
      const service = openDiskStore(dir);
      const meta = await service.save(readable('local bytes'), 'local.txt');
      const got = await service.get(meta.id);

      expect(got.meta).toEqual(meta);
      expect((await readAll(got.stream())).toString()).toBe('local bytes');
      expect((await readAll(got.stream({ start: 6, end: 10 }))).toString()).toBe('bytes');
      const diskFiles = await readdir(join(dir, 'files'));
      expect(diskFiles).toHaveLength(1);
      expect(diskFiles[0]).not.toContain('.tmp.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('cleans up temp files and writes no final key when the source stream fails mid-upload', async () => {
    const failing = Readable.from((async function* () {
      yield Buffer.from('partial');
      throw new Error('source exploded');
    })());
    const tmpBefore = (await readdir(tmpdir())).filter((entry) => entry.startsWith('kimi-file-save-'));

    await expect(store().save(failing, 'broken.bin')).rejects.toThrow('source exploded');
    expect(await backend.list('files')).toHaveLength(0);
    expect(await backend.list('file')).toHaveLength(0);
    const tmpAfter = (await readdir(tmpdir())).filter((entry) => entry.startsWith('kimi-file-save-'));
    expect(tmpAfter).toEqual(tmpBefore);
  });

  it('cleans up the final key when blob storage write fails', async () => {
    const blobs = ix.get(IBlobStore);
    vi.spyOn(blobs, 'putStream').mockImplementationOnce(async (scope, key, source) => {
      for await (const chunk of source) {
        void chunk;
      }
      await backend.write(scope, key, Buffer.from('partial'));
      throw new Error('disk full');
    });

    await expect(store().save(readable('payload'), 'p.txt')).rejects.toThrow('disk full');
    expect(await backend.list('files')).toHaveLength(0);
  });
});
