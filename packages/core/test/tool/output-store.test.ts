// Memory/file output store 的生命周期与持久化测试，不依赖 executor、loop 或模型投影。
import { appendFile, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ExternalFileBody, FileBody, memoryOutputStore } from '#/tool/output-store';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'core-tool-output-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

describe('memoryOutputStore', () => {
  it('tracks UTF-8 offsets, previews and reads', async () => {
    const output = memoryOutputStore().open('unicode');
    expect(output.append('hello ')).toBe(0);
    expect(output.append('世界')).toBe(6);
    await output.flush();

    expect(output.preview()).toMatchObject({ totalBytes: 12, preview: 'hello 世界', truncated: false });
    expect(await output.read(0, 5)).toBe('hello');
    expect(await output.read(6, 6)).toBe('世界');
    expect(await output.read(12, 1)).toBe('');
  });

  it('treats empty writes as offsets without appending content or events', () => {
    const output = memoryOutputStore().open('empty');
    let notifications = 0;
    output.onAppend?.(() => {
      notifications += 1;
    });
    expect(output.append('')).toBe(0);
    expect(output.append('x')).toBe(0);
    expect(output.append('')).toBe(1);
    expect(notifications).toBe(1);
    expect(output.preview()).toMatchObject({ totalBytes: 1, preview: 'x' });
  });

  // 来源：PR #3227 的 core 输出保留子集，只验证保留窗口与真实 totalBytes，不涉及 agent spill 元数据。
  // https://github.com/MoonshotAI/kimi-code/pull/3227
  it('retains a bounded tail while preserving the true total size', async () => {
    const retained = 1024 * 1024;
    const output = memoryOutputStore().open('retention');
    output.append(`${'x'.repeat(retained)}tail`);

    expect(output.preview(4)).toMatchObject({
      totalBytes: retained + 4,
      preview: 'tail',
      truncated: true,
    });
    expect(await output.read(retained, 4)).toBe('tail');
    expect(await output.read(0, 4)).toBe('');
  });

  it('notifies append listeners and stops after unsubscribe', () => {
    const output = memoryOutputStore().open('listeners');
    const events: string[] = [];
    const unsubscribe = output.onAppend?.((chunk, offset) => {
      events.push(`${chunk}:${offset}`);
    });
    output.append('a');
    unsubscribe?.();
    output.append('b');
    expect(events).toEqual(['a:0']);
    expect(output.preview().preview).toBe('ab');
  });

  it('rejects writes after close while preserving reads and close idempotence', async () => {
    const output = memoryOutputStore().open('closed');
    output.append('saved');
    const closing = output.close();
    expect(output.close()).toBe(closing);
    await closing;

    expect(output.closed).toBe(true);
    expect(output.append('ignored')).toBeUndefined();
    expect(output.error()).toBe('Tool output is closed');
    expect(output.preview()).toMatchObject({ preview: 'saved', error: 'Tool output is closed' });
    expect(await output.read(0, 5)).toBe('saved');
  });

  it('allows one writer at a time and releases the writer on close', async () => {
    const store = memoryOutputStore();
    const first = store.open('writer');
    const second = store.open('writer');
    expect(second.append('blocked')).toBeUndefined();
    expect(second.error()).toBe('Tool output is already open for writing');

    await first.close();
    const third = store.open('writer');
    expect(third.append('accepted')).toBe(0);
    await third.close();
  });
});

describe('As a long-running tool caller, I want bounded output retention and safe read limits so that streaming output remains usable', () => {
  it('evicts old chunks across several appends while preserving totalBytes and the tail', async () => {
    const retained = 1024 * 1024;
    const half = retained / 2;
    const output = memoryOutputStore().open('chunked-retention');
    expect(output.append('x'.repeat(half))).toBe(0);
    expect(output.append('x'.repeat(half))).toBe(half);
    expect(output.append('tail')).toBe(retained);

    expect(output.preview(4)).toMatchObject({
      totalBytes: retained + 4,
      preview: 'tail',
      truncated: true,
    });
    expect(await output.read(0, 1)).toBe('');
    expect(await output.read(retained, 4)).toBe('tail');
  });

  it('uses byte-count defaults for non-finite preview and read arguments', async () => {
    const output = memoryOutputStore().open('non-finite-counts');
    output.append('abc');

    expect(output.preview(Number.POSITIVE_INFINITY)).toMatchObject({
      totalBytes: 3,
      preview: 'abc',
    });
    expect(await output.read(Number.NaN, 3)).toBe('abc');
    expect(await output.read(0, Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('FileBody', () => {
  it('hands off a closing file writer without losing queued bytes', async () => {
    const path = join(await temporaryDirectory(), 'handoff.log');
    const body = new FileBody(path);
    const first = body.open();
    first.append('one');
    const closing = first.close();
    const next = body.open();
    expect(next.append('two')).toBe(3);
    await closing;
    const competing = body.open();
    competing.append('blocked');
    expect(competing.error()).toBe('Tool output is already open for writing');
    await next.close();
    expect(await next.read(0, 6)).toBe('onetwo');
  });

  // 来源：PR #3227 的 core 文件恢复子集，验证关闭后仍可读取原始内容，不覆盖 agent 级 spill 文案。
  // https://github.com/MoonshotAI/kimi-code/pull/3227
  it('restores bytes, offsets, previews and reads after close and reopen', async () => {
    const directory = await temporaryDirectory();
    const initial = new FileBody(join(directory, 'restart-task.log')).open();
    expect(initial.append('hello ')).toBe(0);
    expect(initial.append('世界')).toBe(6);
    await initial.close();

    const reopened = new FileBody(join(directory, 'restart-task.log')).open();
    expect(reopened.preview()).toMatchObject({
      totalBytes: 12,
      preview: 'hello 世界',
      path: join(directory, 'restart-task.log'),
    });
    expect(await reopened.read(0, 5)).toBe('hello');
    expect(reopened.append('!')).toBe(12);
    await reopened.close();

    const reader = new FileBody(join(directory, 'restart-task.log')).open();
    expect(reader.preview()).toMatchObject({ totalBytes: 13, preview: 'hello 世界!' });
    expect(await reader.read(6, 6)).toBe('世界');
    expect(await reader.read(12, 1)).toBe('!');
    await reader.close();
  });

  it('restores the retained tail and original file size after a large append', async () => {
    const directory = await temporaryDirectory();
    const retained = 1024 * 1024;
    const output = new FileBody(join(directory, 'large-task.log')).open();
    output.append(`${'x'.repeat(retained)}tail`);
    await output.close();

    const restored = new FileBody(join(directory, 'large-task.log')).open();
    expect(restored.preview(4)).toMatchObject({
      totalBytes: retained + 4,
      preview: 'tail',
      truncated: true,
    });
    expect(await restored.read(0, 1)).toBe('x');
    expect(await restored.read(retained, 4)).toBe('tail');
    await restored.close();
  });

  it('surfaces persistence failures through flush and error state', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, 'not-a-directory');
    await writeFile(file, 'file');
    const output = new FileBody(join(file, 'nested', 'failed-task.log')).open();
    expect(output.append('x')).toBe(process.platform === 'win32' ? 0 : undefined);
    await expect(output.flush()).rejects.toThrow();
    expect(output.append('x')).toBeUndefined();
    expect(output.error()).toBeTypeOf('string');
  });

});

describe('As an output consumer, I want explicit persistence failures and safe file restoration so that saved output is never silently lost', () => {
  it('records the first asynchronous persistence failure and skips queued writes', async () => {
    const directory = await temporaryDirectory();
    const output = new FileBody(join(directory, 'queued-failure.log')).open();
    await rm(directory, { recursive: true });
    await writeFile(directory, 'file');

    expect(output.append('first')).toBe(0);
    expect(output.append('second')).toBe(5);
    await expect(output.flush()).rejects.toThrow();
    const failure = output.error();
    expect(failure).toBeTypeOf('string');
    expect(output.preview()).toMatchObject({ totalBytes: 11, error: failure });
  });

  it('returns an empty read when the persisted file disappears', async () => {
    const directory = await temporaryDirectory();
    const output = new FileBody(join(directory, 'disappearing-task.log')).open();
    output.append('saved');
    await output.close();
    await rm(join(directory, 'disappearing-task.log'));

    expect(await output.read(0, 5)).toBe('');
  });

  it('restores an existing empty log without failure', async () => {
    const directory = await temporaryDirectory();
    await writeFile(join(directory, 'empty-task.log'), '');
    const output = new FileBody(join(directory, 'empty-task.log')).open();

    expect(output.preview()).toMatchObject({
      totalBytes: 0,
      preview: '',
      truncated: false,
      error: undefined,
    });
    expect(output.append('x')).toBe(0);
    await output.close();
    expect(await output.read(0, 1)).toBe('x');
  });
});

describe('ExternalFileBody', () => {
  it('reads live file size, tail previews, and windows written by an external process without appending', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'external.log');
    const output = new ExternalFileBody(path, 0o700).open();

    expect(output.preview()).toMatchObject({ totalBytes: 0, preview: '', truncated: false, path });
    expect(await output.read(0, 10)).toBe('');

    await writeFile(path, '0123456789');
    await appendFile(path, 'abcdef');

    expect(output.preview(6)).toMatchObject({
      totalBytes: 16,
      preview: 'abcdef',
      truncated: true,
      path,
    });
    expect(output.preview(0)).toMatchObject({ totalBytes: 16, preview: '', truncated: true });
    expect(await output.read(4, 5)).toBe('45678');
    expect(await output.read(14, 10)).toBe('ef');
    expect(await output.read(16, 1)).toBe('');

    expect(output.append('parent-must-not-write')).toBeUndefined();
    await output.flush();
    expect(await output.read(0, 100)).toBe('0123456789abcdef');

    await output.close();
    expect(output.preview(4)).toMatchObject({ totalBytes: 16, preview: 'cdef', truncated: true });
  });

  it('follows appended bytes from a start offset and flushes remaining output on close', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'follow.log');
    await writeFile(path, 'first\n');
    const output = new ExternalFileBody(path, 0o700).open();
    const chunks: { readonly offset: number; readonly text: string }[] = [];
    const unfollow = output.follow?.(6, (text, offset) => chunks.push({ offset, text })) ?? (() => {});

    await appendFile(path, 'second\n');
    await vi.waitFor(() => {
      expect(chunks.map((chunk) => chunk.text).join('')).toBe('second\n');
    });
    expect(chunks[0]?.offset).toBe(6);

    await appendFile(path, 'tail');
    await output.close();
    unfollow();
    expect(chunks.map((chunk) => chunk.text).join('')).toBe('second\ntail');
  });

  it('waits for a deferred start offset before reading historical file bytes', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'deferred-follow.log');
    await writeFile(path, '0123456789');
    const output = new ExternalFileBody(path, 0o700).open();
    const start: { offset?: number } = {};
    const chunks: { readonly offset: number; readonly text: string }[] = [];
    const unfollow = output.follow?.(() => start.offset, (text, offset) => chunks.push({ offset, text })) ?? (() => {});

    expect(chunks).toEqual([]);
    start.offset = 8;
    await appendFile(path, 'ab');
    await vi.waitFor(() => {
      expect(chunks.map((chunk) => chunk.text).join('')).toBe('89ab');
    });
    expect(chunks[0]?.offset).toBe(8);
    unfollow();
    await output.close();
  });

  it('delivers the final file bytes when the tail cursor arrives after close', async () => {
    const path = join(await temporaryDirectory(), 'last.log');
    await writeFile(path, '始');
    const output = new ExternalFileBody(path).open();
    let cursor: number | undefined;
    const chunks: [string, number][] = [];
    const stop = output.follow!(() => cursor, (text, offset) => chunks.push([text, offset]));
    try {
      await appendFile(path, '尾');
      await output.close();
      cursor = 3;
      await vi.waitFor(() => expect(chunks).toEqual([['尾', 3]]));
    } finally {
      stop();
    }
  });

  it('stops delivering an in-flight read as soon as its reader unsubscribes', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'unfollow.log');
    await writeFile(path, 'pending');
    const probe = await open(path, 'r');
    const proto = Object.getPrototypeOf(probe) as { read: (...args: unknown[]) => Promise<unknown> };
    await probe.close();
    const entered = deferred();
    const resume = deferred();
    const read = proto.read;
    const spy = vi.spyOn(proto, 'read').mockImplementationOnce(async function (this: unknown, ...args) {
      const result = await read.apply(this, args);
      entered.resolve();
      await resume.promise;
      return result;
    });
    const output = new ExternalFileBody(path).open();
    const events: string[] = [];
    const stop = output.follow!(0, text => events.push(text));
    try {
      await entered.promise;
      const drain = output.drain!();
      stop();
      events.push('unsubscribed');
      resume.resolve();
      await drain;
      expect(events).toEqual(['unsubscribed']);
    } finally {
      resume.resolve();
      spy.mockRestore();
      stop();
      await output.close();
    }
  });

  it('reads final output written while an in-flight pump was observing EOF during drain', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'drain-race.log');
    await writeFile(path, 'first\n');
    const output = new ExternalFileBody(path, 0o700).open();
    const chunks: string[] = [];
    const unfollow = output.follow?.(0, (text) => chunks.push(text)) ?? (() => {});
    await vi.waitFor(() => {
      expect(chunks.join('')).toBe('first\n');
    });

    let releaseStat!: () => void;
    let statEntered!: () => void;
    const entered = new Promise<void>((resolve) => { statEntered = resolve; });
    const gate = new Promise<void>((resolve) => { releaseStat = resolve; });
    let intercepted = false;
    const probe = await open(path, 'r');
    const proto = Object.getPrototypeOf(probe) as { stat: () => Promise<{ size: number }> };
    await probe.close();
    const originalStat = proto.stat;
    const spy = vi.spyOn(proto, 'stat').mockImplementation(async function (this: unknown) {
      const snapshot = await originalStat.call(this as never);
      if (!intercepted) {
        intercepted = true;
        statEntered();
        await gate;
      }
      return snapshot;
    });
    try {
      await entered;
      await appendFile(path, 'last\n');
      const draining = output.drain?.();
      releaseStat();
      await draining;
      unfollow();
      expect(chunks.join('')).toBe('first\nlast\n');
    } finally {
      spy.mockRestore();
      unfollow();
      await output.close();
    }
  });
});
