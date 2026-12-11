import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAIN_LOG_PENDING_MAX, MainLogWriter } from '../../../src/main/diagnostics/main-log-writer';

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'main-log-writer-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe('MainLogWriter', () => {
  it('writes queued lines asynchronously', async () => {
    const path = join(workDir, 'app.log');
    const writer = new MainLogWriter({ path, maxBytes: 1024, rotatedFiles: 3 });
    writer.enqueue('first\n');
    writer.enqueue('second\n');
    expect(await writer.flush()).toBe(true);
    expect(await readFile(path, 'utf-8')).toBe('first\nsecond\n');
  });

  it('keeps every rotated file within the configured size', async () => {
    const path = join(workDir, 'app.log');
    const writer = new MainLogWriter({ path, maxBytes: 64, rotatedFiles: 3 });
    for (let index = 0; index < 100; index += 1) writer.enqueue(`${String(index).padStart(2, '0')} ${'x'.repeat(20)}\n`);
    expect(await writer.flush()).toBe(true);
    const files = await readdir(workDir);
    expect(files).toContain('app.log.1');
    for (const file of files) expect((await stat(join(workDir, file))).size).toBeLessThanOrEqual(64);
  });

  it('preserves an in-flight batch in the synchronous exit fallback', async () => {
    const path = join(workDir, 'app.log');
    let release = (): void => {};
    const append = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const writer = new MainLogWriter({ path, maxBytes: 1024, rotatedFiles: 3, append });
    writer.enqueue('in-flight\n');
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    writer.flushSync();
    expect(await readFile(path, 'utf-8')).toBe('in-flight\n');
    release();
    await writer.flush();
  });

  it('does not append an active batch twice after append finishes but sync remains pending', async () => {
    const path = join(workDir, 'app.log');
    let release = (): void => {};
    const append = vi.fn(async (target: string, body: string, onAppended: () => void) => {
      await writeFile(target, body, { flag: 'a' });
      onAppended();
      await new Promise<void>((resolve) => { release = resolve; });
    });
    const writer = new MainLogWriter({ path, maxBytes: 1024, rotatedFiles: 3, append });
    writer.enqueue('already-appended\n');
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    writer.flushSync();
    expect(await readFile(path, 'utf-8')).toBe('already-appended\n');
    release();
    expect(await writer.flush()).toBe(true);
    expect(await readFile(path, 'utf-8')).toBe('already-appended\n');
  });

  it('coalesces sustained logging into one drain at a time', async () => {
    const path = join(workDir, 'app.log');
    const releases: Array<() => void> = [];
    const append = vi.fn(() => new Promise<void>((resolve) => { releases.push(resolve); }));
    const writer = new MainLogWriter({ path, maxBytes: 1024 * 1024, rotatedFiles: 3, append });
    for (let index = 0; index < 100; index += 1) writer.enqueue(`first-${index}\n`);
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    for (let index = 0; index < 100; index += 1) writer.enqueue(`second-${index}\n`);
    await Promise.resolve();
    expect(append).toHaveBeenCalledOnce();
    releases[0]!();
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2));
    releases[1]!();
    expect(await writer.flush()).toBe(true);
  });

  it('restarts draining work that arrived during a failed append', async () => {
    const path = join(workDir, 'app.log');
    let rejectFirst = (_error: unknown): void => {};
    const append = vi.fn((_target: string, _body: string, onAppended: () => void) => {
      if (append.mock.calls.length > 1) {
        onAppended();
        return Promise.resolve();
      }
      return new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
    });
    const writer = new MainLogWriter({ path, maxBytes: 1024, rotatedFiles: 3, append, retryInitialDelayMs: 5 });
    writer.enqueue('first\n');
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    writer.enqueue('arrived-during-failure\n');
    rejectFirst(new Error('temporary failure'));
    await vi.waitFor(() => expect(append).toHaveBeenCalledTimes(2));
    expect(await writer.flush()).toBe(true);
  });

  it('preserves drops added while an active batch carries an older marker', async () => {
    const path = join(workDir, 'app.log');
    const bodies: string[] = [];
    let release = (): void => {};
    const append = vi.fn((_target: string, body: string, onAppended: () => void) => {
      bodies.push(body);
      if (bodies.length > 1) {
        onAppended();
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        release = () => {
          onAppended();
          resolve();
        };
      });
    });
    const writer = new MainLogWriter({ path, maxBytes: 1024 * 1024, rotatedFiles: 3, append });
    for (let index = 0; index < MAIN_LOG_PENDING_MAX + 2; index += 1) writer.enqueue(`line-${index}\n`);
    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce());
    writer.enqueue('overflow-a\n');
    writer.enqueue('overflow-b\n');
    release();
    expect(await writer.flush()).toBe(true);
    expect(bodies[0]).toContain('dropped 2 entries');
    expect(bodies[1]).toContain('dropped 2 entries');
  });

  it('rechecks file size after an external rotation', async () => {
    const path = join(workDir, 'app.log');
    const writer = new MainLogWriter({ path, maxBytes: 64, rotatedFiles: 3 });
    writer.enqueue(`${'a'.repeat(50)}\n`);
    expect(await writer.flush()).toBe(true);
    await rename(path, `${path}.external`);
    writer.enqueue(`${'b'.repeat(20)}\n`);
    expect(await writer.flush()).toBe(true);
    expect(await readFile(path, 'utf-8')).toBe(`${'b'.repeat(20)}\n`);
    expect(await readdir(workDir)).not.toContain('app.log.1');
  });

  it('keeps exit logs when synchronous rotation fails', async () => {
    const path = join(workDir, 'app.log');
    await writeFile(path, `${'a'.repeat(60)}\n`);
    await mkdir(`${path}.1`);
    await writeFile(join(`${path}.1`, 'blocked'), 'x');
    const append = vi.fn(async () => {});
    const writer = new MainLogWriter({ path, maxBytes: 64, rotatedFiles: 1, append });
    writer.enqueue('exit\n');
    writer.flushSync();
    expect(await readFile(path, 'utf-8')).toBe(`${'a'.repeat(60)}\nexit\n`);
    await writer.flush();
  });

  it('reports queued and failed write states', async () => {
    const path = join(workDir, 'app.log');
    const states: boolean[] = [];
    const writer = new MainLogWriter({
      path,
      maxBytes: 1024,
      rotatedFiles: 3,
      append: async () => { throw new Error('disk unavailable'); },
      onSettled: (written) => { states.push(written); },
    });
    writer.enqueue('line\n');
    expect(await writer.flush()).toBe(false);
    writer.enqueue('retry\n');
    expect(await writer.flush()).toBe(false);
    expect(states).toEqual([true, false, false]);
  });
});
