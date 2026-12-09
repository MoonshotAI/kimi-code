// Memory/file output store 的生命周期与持久化测试，不依赖 executor、loop 或模型投影。
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileBody, memoryOutputStore } from '#/tool/output-store';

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

  it('reads disk writes uniformly in preview and read without calling append', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'external-task.log');
    const output = new FileBody(path).open();

    const prepared = await output.prepareFile?.();
    expect(prepared).toBe(path);

    await appendFile(path, 'line1\n');
    expect(output.preview()).toMatchObject({
      totalBytes: 6,
      preview: 'line1\n',
      truncated: false,
      path,
    });

    const retained = 1024 * 1024;
    await appendFile(path, `${'a'.repeat(retained)}TAIL`);
    const snapshot = output.preview(Number.MAX_SAFE_INTEGER);
    expect(snapshot.totalBytes).toBe(6 + retained + 4);
    expect(Buffer.byteLength(snapshot.preview)).toBe(retained);
    expect(snapshot.preview.endsWith('TAIL')).toBe(true);
    expect(snapshot.truncated).toBe(true);
    expect(await output.read(0, 6)).toBe('line1\n');
    expect(await output.read(6 + retained, 4)).toBe('TAIL');
    await output.close();
  });

  it('keeps synchronous preview consistent with queued append writes across flush', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'queued-preview.log');
    const output = new FileBody(path).open();

    expect(output.append('alpha-')).toBe(0);
    expect(output.append('beta')).toBe(6);
    expect(output.preview()).toMatchObject({
      totalBytes: 10,
      preview: 'alpha-beta',
      truncated: false,
    });

    await output.flush();
    expect(output.preview()).toMatchObject({
      totalBytes: 10,
      preview: 'alpha-beta',
      truncated: false,
    });
    await output.close();
  });

  it('streams external disk appends via onAppend with contiguous UTF-8 offsets and stops on close', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'streamed-task.log');
    const output = new FileBody(path).open();
    const events: Array<{ readonly offset: number; readonly text: string }> = [];
    const unsubscribe = output.onAppend?.((text, offset) => {
      events.push({ offset, text });
    });

    await output.prepareFile?.();
    const arrow = Buffer.from('➜', 'utf8');
    await appendFile(path, Buffer.concat([Buffer.from('ok '), arrow.subarray(0, 2)]));
    await vi.waitFor(() => {
      expect(events.map((event) => event.text).join('')).toBe('ok ');
    });
    expect(events).toEqual([{ offset: 0, text: 'ok ' }]);

    await appendFile(path, Buffer.concat([arrow.subarray(2), Buffer.from(' done\n')]));
    await vi.waitFor(() => {
      expect(events.map((event) => event.text).join('')).toBe('ok ➜ done\n');
    });

    let expectedOffset = 0;
    for (const event of events) {
      expect(event.offset).toBe(expectedOffset);
      expectedOffset += Buffer.byteLength(event.text, 'utf8');
    }
    expect(expectedOffset).toBe(Buffer.byteLength('ok ➜ done\n', 'utf8'));

    await output.close();
    unsubscribe?.();
    const countAfterClose = events.length;
    await appendFile(path, 'after-close\n');
    await output.flush();
    expect(events).toHaveLength(countAfterClose);
  });

  it('preserves multibyte UTF-8 boundaries across 64KiB chunks during final drain on close', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'utf8-final-drain.log');
    const output = new FileBody(path).open();
    const events: Array<{ readonly offset: number; readonly text: string }> = [];
    const unsubscribe = output.onAppend?.((text, offset) => {
      events.push({ offset, text });
    });

    await output.prepareFile?.();
    const payload = '你'.repeat(30_000);
    await appendFile(path, payload);
    await output.close();
    unsubscribe?.();

    expect(events.length).toBeGreaterThanOrEqual(2);
    const combined = events.map((event) => event.text).join('');
    expect(combined).toBe(payload);
    expect(combined).not.toContain('\uFFFD');
    let expectedOffset = 0;
    for (const event of events) {
      expect(event.offset).toBe(expectedOffset);
      expectedOffset += Buffer.byteLength(event.text, 'utf8');
    }
    expect(expectedOffset).toBe(Buffer.byteLength(payload, 'utf8'));

    const truncatedPath = join(directory, 'utf8-final-truncated.log');
    const truncatedOutput = new FileBody(truncatedPath).open();
    const truncatedEvents: Array<{ readonly offset: number; readonly text: string }> = [];
    const unsubscribeTruncated = truncatedOutput.onAppend?.((text, offset) => {
      truncatedEvents.push({ offset, text });
    });

    await truncatedOutput.prepareFile?.();
    const trailingIncomplete = Buffer.from('你', 'utf8').subarray(0, 2);
    await appendFile(truncatedPath, Buffer.concat([Buffer.from(payload, 'utf8'), trailingIncomplete]));
    await truncatedOutput.close();
    unsubscribeTruncated?.();

    expect(truncatedEvents.length).toBeGreaterThanOrEqual(2);
    expect(truncatedEvents[0]!.text).not.toContain('\uFFFD');
    expect(truncatedEvents.map((event) => event.text).join('')).toBe(`${payload}\uFFFD`);
  });

  it('keeps streamed UTF-8 byte offsets contiguous when decoding invalid UTF-8 bytes', async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, 'invalid-utf8.log');
    const body = new FileBody(path);
    const output = body.open();
    const events: Array<{ readonly offset: number; readonly text: string }> = [];
    const unsubscribe = output.onAppend?.((text, offset) => {
      events.push({ offset, text });
    });

    await output.prepareFile?.();
    await appendFile(path, Buffer.concat([Buffer.from('history\n', 'utf8'), Buffer.from([0xff])]));
    await output.flush();
    await appendFile(path, Buffer.from('READY\n', 'utf8'));
    await output.close();
    unsubscribe?.();

    expect(events).toEqual([
      { offset: 0, text: 'history\n\uFFFD' },
      { offset: 11, text: 'READY\n' },
    ]);

    let buffer: { text: string; endOffset: number } | undefined;
    for (const event of events) {
      const endOffset = event.offset + Buffer.byteLength(event.text, 'utf8');
      const text = buffer !== undefined && buffer.endOffset === event.offset ? buffer.text + event.text : event.text;
      buffer = { text, endOffset };
    }
    expect(buffer).toEqual({ text: 'history\n\uFFFDREADY\n', endOffset: 17 });
    expect(body.tailOffsetFor(9, Buffer.from('READY\n', 'utf8'))).toBe(11);
  });
});
