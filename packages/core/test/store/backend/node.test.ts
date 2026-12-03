import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FileStorageService } from '#/store/backend/node';

const isWin = process.platform === 'win32';
const encoder = new TextEncoder();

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

  it.skipIf(isWin)('translates non-ENOENT failures into StorageError(io_failed)', async () => {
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

  it.skipIf(isWin)('translates write failures into StorageError(io_failed)', async () => {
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

describe('FileStorageService — scope containment', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fss-scope-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('allows nested keys inside a scope and the scope root for an empty key', async () => {
    const svc = new FileStorageService(dir);
    await svc.write('sessions/s1/blobs', 'meta/f_1.json', encoder.encode('{}'));
    expect(new TextDecoder().decode(await svc.read('sessions/s1/blobs', 'meta/f_1.json'))).toBe('{}');
    expect(svc.pathFor('sessions/s1/blobs', 'meta/f_1.json')).toBe(join(dir, 'sessions/s1/blobs/meta/f_1.json'));
    expect(svc.pathFor('sessions', '')).toBe(join(dir, 'sessions'));
  });

  it('refuses keys and scopes that escape their root', async () => {
    await mkdir(join(dir, 'blobs'), { recursive: true });
    await writeFile(join(dir, 'secret.bin'), 'top-secret');
    const svc = new FileStorageService(dir);

    expect(svc.pathFor('blobs', '../secret.bin')).toBeUndefined();
    expect(svc.pathFor('blobs', '../../../../etc/passwd')).toBeUndefined();
    expect(svc.pathFor('blobs', join(dir, 'secret.bin'))).toBeUndefined();
    expect(svc.pathFor('../outside', 'x')).toBeUndefined();
    expect(await svc.read('blobs', '../secret.bin')).toBeUndefined();
    expect(await svc.size('blobs', '../secret.bin')).toBeUndefined();
    expect(svc.sizeSync('blobs', '../secret.bin')).toBeUndefined();
    expect(await svc.mtime('blobs', '../secret.bin')).toBeUndefined();
    expect(await svc.list('../outside')).toEqual([]);
    const streamed: Uint8Array[] = [];
    for await (const chunk of svc.readStream('blobs', '../secret.bin')) streamed.push(chunk);
    expect(streamed).toEqual([]);
    await expect(svc.write('blobs', '../pwned.bin', encoder.encode('x'))).rejects.toThrow('escapes scope');
    await expect(svc.append('blobs', '../secret.bin', encoder.encode('x'))).rejects.toThrow('escapes scope');
    await svc.delete('blobs', '../secret.bin');
    expect(new TextDecoder().decode(await svc.read('.', 'secret.bin'))).toBe('top-secret');
  });
});
