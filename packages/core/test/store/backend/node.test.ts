import { constants } from 'node:fs';
import {
  mkdtemp,
  mkdir,
  open,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileStorageService } from '#/store/backend/node';

const renameObserver = vi.hoisted(() => ({ onFailure: undefined as ((error: unknown) => void) | undefined }));

const fsBoundary = vi.hoisted(() => ({
  open: vi.fn<typeof import('node:fs/promises').open>(),
  syncDir: vi.fn<(dir: string) => Promise<void>>(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  fsBoundary.open.mockImplementation(actual.open);
  return {
    ...actual,
    open: fsBoundary.open,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      try {
        await actual.rename(...args);
      } catch (error) {
        renameObserver.onFailure?.(error);
        throw error;
      }
    },
  };
});

vi.mock('#/utils/fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/utils/fs')>();
  return { ...actual, syncDir: fsBoundary.syncDir };
});

beforeEach(async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  fsBoundary.open.mockReset();
  fsBoundary.open.mockImplementation(actual.open);
  fsBoundary.syncDir.mockReset();
  fsBoundary.syncDir.mockResolvedValue(undefined);
});

const isWin = process.platform === 'win32';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fsError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

async function fileHandlePrototype(dir: string): Promise<{
  stat(options: { bigint: true }): Promise<{ dev: bigint; ino: bigint }>;
  sync(): Promise<void>;
}> {
  const probe = await open(join(dir, 'probe'), 'a');
  try {
    return Object.getPrototypeOf(probe);
  } finally {
    await probe.close();
  }
}

describe('FileStorageService — directory entry durability', () => {
  let dir: string;
  let services: FileStorageService[];
  let service: FileStorageService;

  function createService(): FileStorageService {
    const created = new FileStorageService(dir);
    services.push(created);
    return created;
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-durable-'));
    services = [];
    service = createService();
  });

  afterEach(async () => {
    try {
      await Promise.all(services.map((created) => created.close()));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['creating a second document in the same scope', 'second.json'],
    ['replacing an existing document', 'first.json'],
  ])('makes the directory entry durable when %s', async (_case, secondKey) => {
    await service.write('scope', 'first.json', encoder.encode('first'));
    await service.write('scope', secondKey, encoder.encode('second'));

    expect(fsBoundary.syncDir.mock.calls).toEqual([[join(dir, 'scope')], [join(dir, 'scope')]]);
  });

  it('makes the directory entry durable when a streamed write replaces a document', async () => {
    await service.write('scope', 'blob.bin', encoder.encode('first'));
    await service.writeStream('scope', 'blob.bin', (async function* () {
      yield encoder.encode('second');
    })());

    expect(fsBoundary.syncDir.mock.calls).toEqual([[join(dir, 'scope')], [join(dir, 'scope')]]);
  });

  it('syncs the directory once for repeated appends to the same log', async () => {
    await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));
    await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));
    await service.append('scope', 'wire.jsonl', encoder.encode('third\n'));

    expect(fsBoundary.syncDir.mock.calls).toEqual(
      process.platform === 'win32'
        ? [[join(dir, 'scope')], [join(dir, 'scope')], [join(dir, 'scope')]]
        : [[join(dir, 'scope')]],
    );
  });

  it('makes each new log in a scope durable', async () => {
    await service.append('scope', 'first.jsonl', encoder.encode('first\n'));
    await service.append('scope', 'second.jsonl', encoder.encode('second\n'));

    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(2);
  });

  it('makes a log durable again after it is deleted and recreated', async () => {
    await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));
    await service.delete('scope', 'wire.jsonl');
    await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));

    expect(fsBoundary.syncDir.mock.calls).toEqual([[join(dir, 'scope')], [join(dir, 'scope')]]);
    expect(decoder.decode(await service.read('scope', 'wire.jsonl'))).toBe('second\n');
  });

  it('makes a log durable again after another writer recreates it', async () => {
    const other = createService();
    await service.append('scope', 'wire.jsonl', encoder.encode('old\n'));
    await unlink(join(dir, 'scope', 'wire.jsonl'));
    await other.append('scope', 'wire.jsonl', encoder.encode('new\n'));
    fsBoundary.syncDir.mockClear();

    await service.append('scope', 'wire.jsonl', encoder.encode('later\n'));

    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
    expect(decoder.decode(await service.read('scope', 'wire.jsonl'))).toBe('new\nlater\n');
  });

  it('makes a log durable again after it is replaced by a document write', async () => {
    await service.append('scope', 'state.json', encoder.encode('first'));
    await service.write('scope', 'state.json', encoder.encode('second'));
    fsBoundary.syncDir.mockClear();

    await service.append('scope', 'state.json', encoder.encode('third'));

    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
    expect(decoder.decode(await service.read('scope', 'state.json'))).toBe('secondthird');
  });

  it('does not report a first append durable before the directory sync finishes', async () => {
    const firstEntered = deferred();
    const secondEntered = deferred();
    const release = deferred();
    fsBoundary.syncDir.mockImplementation(async () => {
      if (firstEntered.settled) secondEntered.resolve();
      else firstEntered.resolve();
      await release.promise;
    });
    const settled: string[] = [];

    const first = service.append('scope', 'wire.jsonl', encoder.encode('first\n')).then(() => {
      settled.push('first');
    });
    await firstEntered.promise;
    const second = service.append('scope', 'wire.jsonl', encoder.encode('second\n')).then(() => {
      settled.push('second');
    });
    await Promise.race([secondEntered.promise, second]);

    expect(settled).toEqual([]);
    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(2);
    release.resolve();
    await Promise.all([first, second]);
    expect(settled.toSorted()).toEqual(['first', 'second']);
  });

  it('syncs every append when the filesystem reports no stable file identity', async () => {
    const statSpy = vi
      .spyOn(await fileHandlePrototype(dir), 'stat')
      .mockResolvedValue({ dev: 0n, ino: 0n });
    try {
      await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));
      await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));
    } finally {
      statSpy.mockRestore();
    }

    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(2);
  });

  it('makes a log durable again after it falls out of the bounded anchor cache', async () => {
    for (let index = 0; index <= 64; index++) {
      await service.append('scope', `wire-${index}.jsonl`, encoder.encode('first\n'));
    }
    fsBoundary.syncDir.mockClear();

    await service.append('scope', 'wire-0.jsonl', encoder.encode('second\n'));

    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
  });

  it.skipIf(isWin).each([
    ['close', (target: FileStorageService) => target.close()],
    [
      'dispose',
      async (target: FileStorageService) => {
        target.dispose();
      },
    ],
  ])('makes a log durable again after %s releases its anchors', async (_case, release) => {
    await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));
    await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));
    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();

    await release(service);
    await service.append('scope', 'wire.jsonl', encoder.encode('third\n'));

    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(2);
  });

  it('creates a log that disappears between the exclusive and the non-creating open', async () => {
    fsBoundary.open.mockRejectedValueOnce(fsError('EEXIST')).mockRejectedValueOnce(fsError('ENOENT'));

    await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));

    const flags = fsBoundary.open.mock.calls.map((call) => call[1]);
    expect(flags).toEqual(['ax', constants.O_WRONLY | constants.O_APPEND, 'ax']);
    expect(decoder.decode(await service.read('scope', 'wire.jsonl'))).toBe('first\n');
    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
  });

  it('appends after a log another writer creates between the two opens', async () => {
    const filePath = join(dir, 'scope', 'wire.jsonl');
    fsBoundary.open.mockRejectedValueOnce(fsError('EEXIST')).mockImplementationOnce(async () => {
      await writeFile(filePath, 'other\n');
      throw fsError('ENOENT');
    });

    await service.append('scope', 'wire.jsonl', encoder.encode('first\n'));

    expect(decoder.decode(await service.read('scope', 'wire.jsonl'))).toBe('other\nfirst\n');
    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
  });

  it.skipIf(isWin)('rejects an append whose key is a dangling symlink', async () => {
    await mkdir(join(dir, 'scope'), { recursive: true });
    await symlink('missing-target', join(dir, 'scope', 'wire.jsonl'));

    await expect(service.append('scope', 'wire.jsonl', encoder.encode('first\n'))).rejects.toMatchObject({
      code: 'storage.not_found',
      details: { op: 'append', errno: 'ENOENT' },
    });
    await expect(stat(join(dir, 'scope', 'missing-target'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fsBoundary.syncDir).not.toHaveBeenCalled();
  });

  it('retries the directory sync after a document replacement fails to sync it', async () => {
    await service.write('scope', 'state.json', encoder.encode('first'));
    fsBoundary.syncDir.mockRejectedValueOnce(new Error('directory fsync failed'));

    await expect(service.write('scope', 'state.json', encoder.encode('second'))).rejects.toMatchObject({
      code: 'storage.io_failed',
      details: { op: 'write' },
    });
    await service.append('scope', 'state.json', encoder.encode('third'));

    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(3);
  });

  it('retries the directory sync after a new log fails to sync its directory', async () => {
    fsBoundary.syncDir.mockRejectedValueOnce(new Error('directory fsync failed'));

    await expect(service.append('scope', 'wire.jsonl', encoder.encode('first\n'))).rejects.toMatchObject({
      code: 'storage.io_failed',
      details: { op: 'append' },
    });
    await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));

    expect(fsBoundary.syncDir).toHaveBeenCalledTimes(2);
  });

  it('syncs the directory after a new log recovers from a failed file sync', async () => {
    const syncSpy = vi
      .spyOn(await fileHandlePrototype(dir), 'sync')
      .mockRejectedValueOnce(new Error('file fsync failed'));
    try {
      await expect(service.append('scope', 'wire.jsonl', encoder.encode('first\n'))).rejects.toMatchObject({
        code: 'storage.io_failed',
        details: { op: 'append' },
      });
      expect(fsBoundary.syncDir).not.toHaveBeenCalled();

      await service.append('scope', 'wire.jsonl', encoder.encode('second\n'));
    } finally {
      syncSpy.mockRestore();
    }

    expect(fsBoundary.syncDir).toHaveBeenCalledOnce();
  });

  it('still resolves a write whose scope directory disappears before the directory sync', async () => {
    fsBoundary.syncDir.mockRejectedValueOnce(fsError('ENOENT'));

    await expect(service.write('scope', 'state.json', encoder.encode('first'))).resolves.toBeUndefined();
  });
});

describe('FileStorageService — file permissions', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-perm-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.skipIf(isWin)('creates scope directories with dirMode (0700)', async () => {
    const svc = new FileStorageService(dir, 0o700, 0o600);
    await svc.write('cron/ws', 'abc.json', encoder.encode('{}'));

    const dirStat = await stat(join(dir, 'cron/ws'));
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  it.skipIf(isWin)('writes documents with fileMode (0600)', async () => {
    const svc = new FileStorageService(dir, 0o700, 0o600);
    await svc.write('cron/ws', 'abc.json', encoder.encode('{"x":1}'));

    const fileStat = await stat(join(dir, 'cron/ws', 'abc.json'));
    expect(fileStat.mode & 0o777).toBe(0o600);
  });

  it.skipIf(isWin)('defaults to the process umask when modes are omitted', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('scope', 'k.json', encoder.encode('{}'));
    const fileStat = await stat(join(dir, 'scope', 'k.json'));
    expect(fileStat.mode & 0o400).toBe(0o400);
  });
});

describe('FileStorageService — error translation', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-err-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps ENOENT semantics: read returns undefined, list returns []', async () => {
    const svc = new FileStorageService(dir);
    expect(await svc.read('scope', 'missing.json')).toBeUndefined();
    expect(await svc.list('missing-scope')).toEqual([]);
    await expect(svc.delete('scope', 'missing.json')).resolves.toBeUndefined();
  });

  it('translates non-ENOENT failures into StorageError(io_failed)', async () => {
    const svc = new FileStorageService(dir);
    await mkdir(join(dir, 'scope', 'adir'), { recursive: true });
    await expect(svc.read('scope', 'adir')).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ code: 'storage.io_failed' });
      const io = error as { details?: Record<string, unknown>; cause?: unknown };
      expect(io.details).toMatchObject({
        path: join(dir, 'scope', 'adir'),
        op: 'read',
        errno: 'EISDIR',
      });
      expect(io.cause).toBeInstanceOf(Error);
      return true;
    });
  });

  it('translates write failures into StorageError(io_failed)', async () => {
    const svc = new FileStorageService(dir);
    await writeFile(join(dir, 'blocked'), 'x');
    await expect(svc.write('blocked', 'k.json', encoder.encode('{}'))).rejects.toMatchObject({
      code: 'storage.io_failed',
      details: { op: 'write', errno: expect.any(String) },
    });
  });
});

describe('FileStorageService — writeStream', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-stream-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes a chunked source and replaces the whole value', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('scope', 'k.bin', encoder.encode('old'));
    await svc.writeStream('scope', 'k.bin', (async function* () {
      yield encoder.encode('aa');
      yield encoder.encode('bbb');
    })());

    const chunks: Uint8Array[] = [];
    for await (const chunk of svc.readStream('scope', 'k.bin')) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe('aabbb');
  });

  it('leaves no target file behind when the source fails mid-stream', async () => {
    const svc = new FileStorageService(dir);
    await expect(
      svc.writeStream('scope', 'k.bin', (async function* () {
        yield encoder.encode('partial');
        throw new Error('boom');
      })()),
    ).rejects.toThrow();

    expect(await svc.read('scope', 'k.bin')).toBeUndefined();
    expect(await svc.list('scope')).toEqual([]);
  });
});

describe('FileStorageService — replacing a value someone is reading', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-replace-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.skipIf(!isWin)('keeps the old value while the replace waits for a reader that holds it open', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('scope', 'state.json', encoder.encode('old'));
    const reader = await open(join(dir, 'scope', 'state.json'), 'r');
    const blocked = deferred<unknown>();
    renameObserver.onFailure = (error) => blocked.resolve(error);
    let writing: Promise<void> | undefined;
    try {
      writing = svc.write('scope', 'state.json', encoder.encode('new'));
      expect(await blocked.promise).toMatchObject({ code: 'EPERM' });
      expect(decoder.decode(await svc.read('scope', 'state.json'))).toBe('old');
    } finally {
      renameObserver.onFailure = undefined;
      await reader.close();
    }
    await writing;
    expect(decoder.decode(await svc.read('scope', 'state.json'))).toBe('new');
  });

  it.skipIf(!isWin)('still replaces a value whose reader never lets go', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('scope', 'state.json', encoder.encode('old'));
    const reader = await open(join(dir, 'scope', 'state.json'), 'r');
    try {
      await svc.write('scope', 'state.json', encoder.encode('new'));
    } finally {
      await reader.close();
    }
    expect(decoder.decode(await svc.read('scope', 'state.json'))).toBe('new');
  });
});

describe('FileStorageService — mtime', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-mtime-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns undefined for a missing file and the stat mtime for an existing one', async () => {
    const svc = new FileStorageService(dir);
    expect(await svc.mtime('scope', 'missing.json')).toBeUndefined();

    await svc.write('scope', 'k.json', encoder.encode('{}'));
    const expected = (await stat(join(dir, 'scope', 'k.json'))).mtimeMs;
    expect(await svc.mtime('scope', 'k.json')).toBe(expected);
  });

  it('reflects rewrites and deletions', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('scope', 'k.json', encoder.encode('{}'));
    const before = await svc.mtime('scope', 'k.json');

    const bumped = new Date(Date.now() + 10_000);
    await utimes(join(dir, 'scope', 'k.json'), bumped, bumped);
    expect(await svc.mtime('scope', 'k.json')).toBeGreaterThan(before ?? 0);

    await svc.delete('scope', 'k.json');
    expect(await svc.mtime('scope', 'k.json')).toBeUndefined();
  });
});
