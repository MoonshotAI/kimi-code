import { mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { atomicWrite, forceReplaceFile, replaceFile } from '#/utils/fs';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename), unlink: vi.fn(actual.unlink) };
});

function onPlatform(platform: NodeJS.Platform): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', descriptor);
  });
}

function failure(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: rename failed`), { code });
}

beforeEach(() => {
  vi.mocked(rename).mockClear();
  vi.mocked(unlink).mockClear();
});

describe('atomicWrite on Windows', () => {
  let dir: string;
  let target: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'atomic-write-'));
    target = join(dir, 'state.json');
    await writeFile(target, 'old');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('replaces an existing file without removing it first', async () => {
    onPlatform('win32');

    await atomicWrite(target, 'new');

    expect(await readFile(target, 'utf8')).toBe('new');
    expect(vi.mocked(unlink)).not.toHaveBeenCalledWith(target);
  });

  it('waits for a reader that blocks the replace instead of removing the file', async () => {
    onPlatform('win32');
    vi.mocked(rename).mockRejectedValueOnce(failure('EPERM')).mockRejectedValueOnce(failure('EBUSY'));

    await atomicWrite(target, 'new');

    expect(await readFile(target, 'utf8')).toBe('new');
    expect(vi.mocked(rename)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(unlink)).not.toHaveBeenCalledWith(target);
  });
});

describe('replaceFile', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up on a reader that keeps blocking the replace on Windows and leaves the target in place', async () => {
    onPlatform('win32');
    vi.useFakeTimers();
    vi.mocked(rename).mockRejectedValue(failure('EACCES'));
    onTestFinished(() => {
      vi.mocked(rename).mockReset();
    });

    const replacing = expect(replaceFile('state.json.tmp', 'state.json')).rejects.toMatchObject({ code: 'EACCES' });
    await vi.runAllTimersAsync();
    await replacing;

    expect(vi.mocked(rename)).toHaveBeenCalledTimes(100);
    expect(vi.mocked(unlink)).not.toHaveBeenCalled();
  });

  it('reports a replace that fails for another reason at once', async () => {
    onPlatform('win32');
    vi.mocked(rename).mockRejectedValueOnce(failure('EXDEV'));

    await expect(replaceFile('state.json.tmp', 'state.json')).rejects.toMatchObject({ code: 'EXDEV' });

    expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(unlink)).not.toHaveBeenCalled();
  });

  it('reports a blocked replace at once outside Windows', async () => {
    onPlatform('linux');
    vi.mocked(rename).mockRejectedValueOnce(failure('EPERM'));

    await expect(replaceFile('state.json.tmp', 'state.json')).rejects.toMatchObject({ code: 'EPERM' });

    expect(vi.mocked(rename)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(unlink)).not.toHaveBeenCalled();
  });
});

describe('forceReplaceFile', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('removes and replaces the target only once a reader has blocked every retry on Windows', async () => {
    onPlatform('win32');
    vi.useFakeTimers();
    vi.mocked(rename).mockRejectedValue(failure('EACCES'));
    vi.mocked(unlink).mockImplementationOnce(async () => {
      vi.mocked(rename).mockReset();
      vi.mocked(rename).mockResolvedValueOnce(undefined);
    });

    const replacing = forceReplaceFile('state.json.tmp', 'state.json');
    await vi.runAllTimersAsync();
    await replacing;

    expect(vi.mocked(unlink)).toHaveBeenCalledExactlyOnceWith('state.json');
    expect(vi.mocked(rename)).toHaveBeenCalledExactlyOnceWith('state.json.tmp', 'state.json');
  });

  it('reports a replace that fails for another reason without removing the target', async () => {
    onPlatform('win32');
    vi.mocked(rename).mockRejectedValueOnce(failure('EXDEV'));

    await expect(forceReplaceFile('state.json.tmp', 'state.json')).rejects.toMatchObject({ code: 'EXDEV' });

    expect(vi.mocked(unlink)).not.toHaveBeenCalled();
  });
});
