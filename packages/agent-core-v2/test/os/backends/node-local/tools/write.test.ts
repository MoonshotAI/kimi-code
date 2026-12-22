import { describe, expect, it, vi } from 'vitest';

import type { HostFileStat, IHostFileSystem } from '#/os/interface/hostFileSystem';
import { stubWorkspaceContext } from '../../../../session/workspaceContext/stub-workspace-context';
import { stubAgentEnvironment } from '../../../../environment/stubs';
import { type WriteInput, WriteInputSchema } from '#/agent/tools/os/write/write';
import { WriteTool } from '#/agent/tools/os/write/writeTool';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import {
  prepareNativeTool,
  runNativeTool,
  type NativeToolRunResult,
} from '../../../../tools/fixtures/execute-tool';

const signal = new AbortController().signal;
const PERMISSIVE_WORKSPACE = stubWorkspaceContext('/');

function toolContentString(result: NativeToolRunResult): string {
  const c = result.output;
  if (typeof c !== 'string') {
    throw new TypeError(`expected string content, got ${typeof c}`);
  }
  return c;
}

function createTestEnv(home = '/home'): IHostEnvironment {
  return {
    _serviceBrand: undefined,
    osKind: 'Linux',
    osArch: 'x86_64',
    osVersion: 'test',
    shellName: 'bash',
    shellPath: '/bin/bash',
    pathClass: 'posix',
    homeDir: home,
    ready: Promise.resolve(),
  };
}

interface WriteFsOptions {
  readText?: (path: string) => Promise<string>;
  writeText?: (path: string, data: string) => Promise<void>;
  appendText?: (path: string, data: string) => Promise<void>;
  readBytes?: (path: string, n?: number) => Promise<Uint8Array>;
  writeBytes?: (path: string, data: Uint8Array) => Promise<void>;
  createExclusive?: (path: string, data: Uint8Array) => Promise<boolean>;
  stat?: (path: string) => Promise<HostFileStat>;
  mkdir?: (path: string) => Promise<void>;
  readdir?: (path: string) => Promise<readonly { name: string; isFile: boolean; isDirectory: boolean }[]>;
}

function enoentError(): Error {
  return Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
}

function createWriteFs(options: WriteFsOptions = {}) {
  const readText = vi.fn(
    options.readText ??
      (async () => {
        throw enoentError();
      }),
  );
  const writeText = vi.fn(options.writeText ?? (async () => {}));
  const appendText = vi.fn(options.appendText ?? (async () => {}));
  const readBytes = vi.fn(
    options.readBytes ??
      (async () => {
        throw enoentError();
      }),
  );
  const writeBytes = vi.fn(options.writeBytes ?? (async () => {}));
  const createExclusive = vi.fn(options.createExclusive ?? (async () => true));
  const stat = vi.fn(
    options.stat ?? (async () => ({ isFile: true, isDirectory: true, size: 0 })),
  );
  const mkdir = vi.fn(options.mkdir ?? (async () => {}));
  const readdir = vi.fn(options.readdir ?? (async () => []));
  const fs = {
    cwd: '/',
    readText,
    writeText,
    appendText,
    readBytes,
    writeBytes,
    createExclusive,
    stat,
    mkdir,
    readdir,
  } as unknown as IHostFileSystem;
  return { fs, readText, writeText, appendText, readBytes, writeBytes, createExclusive, stat, mkdir, readdir };
}

function makeToolWithFs(fs: IHostFileSystem, workspace = PERMISSIVE_WORKSPACE) {
  const backend = Object.assign(
    new FakeEnvironment(
      { environmentId: 'local', generation: 'test' },
      { capabilities: ['fs'] },
    ),
    { fs, host: createTestEnv() },
  );
  const environment = stubAgentEnvironment(backend);
  return new WriteTool(environment, workspace);
}

function makeTool(options: WriteFsOptions = {}, workspace = PERMISSIVE_WORKSPACE) {
  const fakes = createWriteFs(options);
  const tool = makeToolWithFs(fakes.fs, workspace);
  return { tool, ...fakes };
}

async function execute(tool: WriteTool, args: WriteInput): Promise<NativeToolRunResult> {
  return runNativeTool(tool, { turnId: 0, toolCallId: 'call_write', args, signal });
}

describe('WriteTool', () => {
  it('exposes current metadata and schema', () => {
    const { tool } = makeTool();

    expect(tool.name).toBe('Write');
    expect(tool.parameters).toMatchObject({
      type: 'object',
      properties: {
        content: { type: 'string' },
        mode: {
          enum: ['overwrite', 'append'],
        },
      },
    });
    expect(WriteInputSchema.safeParse({ path: '/tmp/out.txt', content: 'hello' }).success).toBe(
      true,
    );
    expect(
      WriteInputSchema.safeParse({ path: '/tmp/out.txt', content: 'hello', mode: 'append' })
        .success,
    ).toBe(true);
    expect(
      WriteInputSchema.safeParse({ path: '/tmp/out.txt', content: 'hello', mode: 'bad' }).success,
    ).toBe(false);
    expect(WriteInputSchema.safeParse({ path: '/tmp/out.txt' }).success).toBe(false);
  });

  it('exposes the content on the file_io display so the approval panel can preview it', async () => {
    const { tool } = makeTool();
    const preparation = await prepareNativeTool(tool, {
      path: '/tmp/new.txt',
      content: 'hello\nworld',
    });
    if (preparation?.type !== 'execute') {
      throw new TypeError('expected executable preparation');
    }
    expect(preparation.prepared.display).toEqual({
      kind: 'file_io',
      operation: 'write',
      path: '/tmp/new.txt',
      content: 'hello\nworld',
    });
  });

  it('matches permission args with negated glob path semantics', async () => {
    const { tool } = makeTool({}, stubWorkspaceContext('/workspace'));
    const insideSrc = await prepareNativeTool(tool, { path: './src/a.ts', content: 'x' });
    const outsideSrc = await prepareNativeTool(tool, { path: './README.md', content: 'x' });
    if (insideSrc?.type !== 'execute' || outsideSrc?.type !== 'execute') {
      throw new TypeError('expected executable preparations');
    }

    expect(insideSrc.prepared.matchesRule?.('!./src/**')).toBe(false);
    expect(outsideSrc.prepared.matchesRule?.('!./src/**')).toBe(true);
  });

  it('writes content through fs and reports bytes written', async () => {
    const { tool, writeText } = makeTool();

    const result = await execute(tool, { path: '/tmp/new.txt', content: 'hello' });

    expect(writeText).toHaveBeenCalledWith('/tmp/new.txt', 'hello');
    expect(result.output).toContain('Wrote 5 bytes');
  });

  it('expands leading tilde paths using the kaos home directory', async () => {
    const fakes = createWriteFs();
    const environment = createTestEnv('/home/test');
    const backend = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['fs'] },
      ),
      { fs: fakes.fs, host: environment },
    );
    const environmentService = stubAgentEnvironment(backend);
    const tool = new WriteTool(environmentService, PERMISSIVE_WORKSPACE);

    const result = await execute(tool, { path: '~/notes/today.txt', content: 'hello' });

    expect(fakes.writeText).toHaveBeenCalledWith('/home/test/notes/today.txt', 'hello');
    expect(result.output).toContain('Wrote 5 bytes');
  });

  it('appends content through appendText without reading existing bytes', async () => {
    const { tool, readText, readBytes, writeText, appendText } = makeTool();

    const result = await execute(tool, {
      path: '/tmp/existing.txt',
      content: '\nhello',
      mode: 'append',
    });

    expect(appendText).toHaveBeenCalledWith('/tmp/existing.txt', '\nhello');
    expect(readText).not.toHaveBeenCalled();
    expect(readBytes).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain('Appended 6 bytes');
  });

  it('reports the real UTF-8 byte count for non-ASCII content', async () => {
    const content = 'こんにちは。';
    const expectedBytes = Buffer.byteLength(content, 'utf8');
    expect(expectedBytes).toBe(18);

    const { tool } = makeTool();

    const result = await execute(tool, { path: '/tmp/jp.txt', content });

    expect(result.output).toContain('Wrote 18 bytes');
    expect(result.output).not.toContain('Wrote 6 bytes');
  });

  it('reports the real UTF-8 byte count for content with surrogate-pair emoji', async () => {
    const content = 'hi😀';
    expect(content.length).toBe(4);
    const expectedBytes = Buffer.byteLength(content, 'utf8');
    expect(expectedBytes).toBe(6);

    const { tool } = makeTool();

    const result = await execute(tool, { path: '/tmp/emoji.txt', content });

    expect(result.output).toContain('Wrote 6 bytes');
    expect(result.output).not.toContain('Wrote 4 bytes');
  });

  it('reports the real UTF-8 byte count for non-ASCII append content', async () => {
    const content = 'café';
    const expectedBytes = Buffer.byteLength(content, 'utf8');
    expect(expectedBytes).toBe(5);

    const { tool, appendText } = makeTool();

    const result = await execute(tool, { path: '/tmp/menu.txt', content, mode: 'append' });

    expect(appendText).toHaveBeenCalledWith('/tmp/menu.txt', 'café');
    expect(result.output).toContain('Appended 5 bytes');
  });

  it('creates missing parent directories after the first write misses', async () => {
    const enoent = Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT',
    });
    const { tool, mkdir, writeText } = makeTool({
      stat: vi.fn().mockRejectedValue(enoent),
      writeText: vi.fn().mockRejectedValueOnce(enoent).mockResolvedValue(undefined),
    });

    const result = await execute(tool, { path: '/tmp/missing-dir/file.txt', content: 'data' });

    expect(result.isError).toBeFalsy();
    expect(mkdir).toHaveBeenCalledWith('/tmp/missing-dir', { recursive: true });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith('/tmp/missing-dir/file.txt', 'data');
  });

  it('writes without probing the parent when it already exists', async () => {
    const { tool, stat, mkdir, writeText } = makeTool();

    const result = await execute(tool, { path: '/tmp/exists/file.txt', content: 'data' });

    expect(result.isError).toBeUndefined();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(stat).not.toHaveBeenCalledWith('/tmp/exists');
    expect(mkdir).not.toHaveBeenCalled();
  });

  it('surfaces mkdir failures when a missing parent cannot be created', async () => {
    const enoent = Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT',
    });
    const { tool, writeText } = makeTool({
      stat: vi.fn().mockRejectedValue(enoent),
      writeText: vi.fn().mockRejectedValue(enoent),
      mkdir: vi.fn().mockRejectedValue(new Error('permission denied')),
    });

    const result = await execute(tool, { path: '/tmp/missing-dir/file.txt', content: 'data' });

    expect(result).toMatchObject({ isError: true, output: 'permission denied' });
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('rejects writing when the parent path is not a directory', async () => {
    const enotdir = Object.assign(new Error('ENOTDIR: not a directory'), { code: 'ENOTDIR' });
    const { tool, writeText } = makeTool({
      stat: vi.fn().mockResolvedValue({ isFile: true, isDirectory: false, size: 0 }),
      writeText: vi.fn().mockRejectedValue(enotdir),
    });

    const result = await execute(tool, { path: '/tmp/a-file/child.txt', content: 'data' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toMatch(/not a directory/i);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('writes when the parent directory exists', async () => {
    const { tool, writeText } = makeTool({
      stat: vi.fn().mockResolvedValue({ isFile: false, isDirectory: true, size: 0 }),
    });

    const result = await execute(tool, { path: '/tmp/exists/file.txt', content: 'data' });

    expect(result.isError).toBeUndefined();
    expect(writeText).toHaveBeenCalledWith('/tmp/exists/file.txt', 'data');
  });

  it('surfaces fs write failures as tool errors', async () => {
    const { tool } = makeTool({
      writeText: vi.fn().mockRejectedValue(new Error('disk full')),
    });

    const result = await execute(tool, { path: '/some/file.txt', content: 'data' });

    expect(result).toMatchObject({ isError: true, output: 'disk full' });
  });

  it('allows explicit absolute writes outside the workspace', async () => {
    const { tool, writeText } = makeTool({}, stubWorkspaceContext('/workspace'));

    const result = await execute(tool, { path: '/tmp/pwned.txt', content: 'x' });

    expect(result.isError).toBeUndefined();
    expect(writeText).toHaveBeenCalledWith('/tmp/pwned.txt', 'x');
  });

  it('rejects relative traversal writes before fs I/O', async () => {
    const { tool, writeText } = makeTool(
      {},
      stubWorkspaceContext('/workspace/project'),
    );

    const result = await execute(tool, { path: '../outside.txt', content: 'x' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('absolute path');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('blocks sensitive file writes', async () => {
    const { tool, writeText } = makeTool({}, stubWorkspaceContext('/workspace'));

    const result = await execute(tool, { path: '/workspace/id_rsa', content: 'key' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('sensitive-file pattern');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('round-trips unicode content (CJK + emoji + accented Latin) through fs.writeText', async () => {
    const { tool, writeText } = makeTool();
    const content = 'Hello 世界 🌍\nUnicode: café, naïve, résumé';

    const result = await execute(tool, { path: '/tmp/unicode.txt', content });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/tmp/unicode.txt', content);
  });

  it('writes empty content as a zero-byte file via fs.writeText("")', async () => {
    const { tool, writeText } = makeTool();

    const result = await execute(tool, { path: '/tmp/empty.txt', content: '' });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/tmp/empty.txt', '');
  });

  it('still reports parent-directory ENOENT surfaced by writeText itself', async () => {
    const { tool } = makeTool({
      writeText: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }),
        ),
    });

    const result = await execute(tool, { path: '/tmp/missing-dir/file.txt', content: 'data' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('parent directory does not exist');
  });

  it('appending to a nonexistent file creates it with just the appended bytes', async () => {
    const { tool, readText, readBytes, appendText } = makeTool();

    const result = await execute(tool, {
      path: '/tmp/new-append.txt',
      content: 'New content',
      mode: 'append',
    });

    expect(result.isError).toBeFalsy();
    expect(toolContentString(result).toLowerCase()).toContain('appended');
    expect(appendText).toHaveBeenCalledWith('/tmp/new-append.txt', 'New content');
    expect(readText).not.toHaveBeenCalled();
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('allows absolute writes to a sibling dir that merely shares the work-dir prefix', async () => {
    const { tool, writeText } = makeTool({}, stubWorkspaceContext('/workspace'));

    const result = await execute(tool, { path: '/workspace-sneaky/file.txt', content: 'content' });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/workspace-sneaky/file.txt', 'content');
  });

  it('preserves a UTF-8 BOM when overwriting an existing file', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\n', 'utf8')]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bom.txt', content: 'world\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(Buffer.from(payload).toString('utf8')).toBe('\uFEFFworld\n');
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain(`Wrote ${String(payload.length)} bytes`);
  });

  it('does not add a BOM when overwriting a BOM-less file', async () => {
    const readBytes = vi.fn(async () => Buffer.from('old\n', 'utf8'));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/plain.txt', content: 'new\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/plain.txt', 'new\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 4 bytes');
  });

  it('strips one leading U+FEFF when overwriting a BOM-less file', async () => {
    const readBytes = vi.fn(async () => Buffer.from('old\n', 'utf8'));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/plain.txt', content: '\uFEFFnew\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/plain.txt', 'new\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 4 bytes');
  });

  it('falls back to a literal write when a UTF-8 BOM file carries binary bytes', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0xd8]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bombin.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/bombin.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('normalizes content line endings to the existing file CRLF style', async () => {
    const readBytes = vi.fn(async () => Buffer.from('a\r\nb\r\n', 'utf8'));
    const { tool, writeText } = makeTool({ readBytes });

    const result = await execute(tool, { path: '/tmp/crlf.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/crlf.txt', 'x\r\ny\r\n');
    expect(result.output).toContain('Wrote 6 bytes');
  });

  it('keeps content line endings unchanged when the file has no dominant style', async () => {
    const readBytes = vi.fn(async () => Buffer.from('one\r\ntwo\nthree\r\nfour\n', 'utf8'));
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/tied.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/tied.txt', 'x\ny\n');
  });

  it('normalizes content line endings to the existing file CR-only style', async () => {
    const readBytes = vi.fn(async () => Buffer.from('a\rb\rc', 'utf8'));
    const { tool, writeText } = makeTool({ readBytes });

    const result = await execute(tool, { path: '/tmp/cr.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/cr.txt', 'x\ry\r');
    expect(result.output).toContain('Wrote 4 bytes');
  });

  it('normalizes mixed endings to CR when lone CR dominates', async () => {
    const readBytes = vi.fn(async () => Buffer.from('a\rb\rc\rd\ne', 'utf8'));
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/cr-heavy.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/cr-heavy.txt', 'x\ry\r');
  });

  it('keeps content line endings when lone CR ties with LF', async () => {
    const readBytes = vi.fn(async () => Buffer.from('a\rb\rc\nd\ne', 'utf8'));
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/cr-tied.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/cr-tied.txt', 'x\ny\n');
  });

  it('does not mistake a CRLF split at the sample boundary for CR style', async () => {
    const content = Buffer.from(`${'a'.repeat(8199)}\r\n${'b'.repeat(32)}`, 'utf8');
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      content.subarray(0, n ?? content.length),
    );
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/cut.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/cut.txt', 'x\ny\n');
  });

  it('writes a non-regular file literally without sampling it', async () => {
    const stat = vi.fn(async (path: string) =>
      path === '/tmp/pipe'
        ? { isFile: false, isDirectory: false, size: 0 }
        : { isFile: false, isDirectory: true, size: 0 },
    );
    const readBytes = vi.fn(async () => {
      throw new Error('must not sample a non-regular file');
    });
    const { tool, writeText } = makeTool({ stat, readBytes });

    const result = await execute(tool, { path: '/tmp/pipe', content: 'x\ny\n' });

    expect(result.isError).toBeFalsy();
    expect(readBytes).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('/tmp/pipe', 'x\ny\n');
  });

  it('writes UTF-16LE with BOM when overwriting an existing UTF-16LE file', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\n', 'utf16le')]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16.txt', content: 'x\ny\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(Buffer.from(payload.subarray(2)).toString('utf16le')).toBe('x\r\ny\r\n');
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain(`Wrote ${String(payload.length)} bytes`);
  });

  it('writes UTF-16BE with BOM when overwriting an existing UTF-16BE file', async () => {
    const le = Buffer.from('a\r\n', 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i + 1 < le.length; i += 2) {
      be[i] = le[i + 1]!;
      be[i + 1] = le[i]!;
    }
    const readBytes = vi.fn(async () => Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16be.txt', content: 'x\ny\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 2)]).toEqual([0xfe, 0xff]);
    const leBody = Buffer.alloc(payload.length - 2);
    const body = payload.subarray(2);
    for (let i = 0; i + 1 < body.length; i += 2) {
      leBody[i] = body[i + 1]!;
      leBody[i + 1] = body[i]!;
    }
    expect(leBody.toString('utf16le')).toBe('x\r\ny\r\n');
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain(`Wrote ${String(payload.length)} bytes`);
  });

  it('well-forms lone surrogates when re-encoding a UTF-16 file', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\n', 'utf16le')]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/utf16-lone.txt', content: 'x\uD800y\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect(new TextDecoder('utf-16le', { fatal: true }).decode(payload.subarray(2))).toBe(
      'x\uFFFDy\n',
    );
  });

  it('falls back to a literal write when overwriting an unsupported UTF-32 file', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00, 0x0a, 0x00, 0x00, 0x00]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf32.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf32.txt', 'x\ny\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 4 bytes');
  });

  it('does not double the BOM when the content already starts with one', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\n', 'utf8')]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bom.txt', content: '\uFEFFworld\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect(Buffer.from(payload).toString('utf8')).toBe('\uFEFFworld\n');
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain(`Wrote ${String(payload.length)} bytes`);
  });

  it('does not derive an EOL style from UTF-32 bytes decoded as UTF-8', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.from([
        0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x62, 0x00,
        0x00, 0x00, 0x0a, 0x00, 0x00, 0x00,
      ]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/utf32-eol.txt', content: 'x\r\ny\r\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf32-eol.txt', 'x\r\ny\r\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('falls back to a literal write when the existing file is BOM-less UTF-16', async () => {
    const readBytes = vi.fn(async () => Buffer.from('a\nb\n', 'utf16le'));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/utf16nobom.txt', content: 'x\r\ny\r\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf16nobom.txt', 'x\r\ny\r\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('treats BOM-less UTF-16 bytes that are also valid UTF-8 as a UTF-8 file', async () => {
    const readBytes = vi.fn(async () => Buffer.from('你好世界', 'utf16le'));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/ambig.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/ambig.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write when a UTF-8 BOM file carries UTF-16 bytes', async () => {
    const readBytes = vi.fn(async () =>
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n', 'utf16le')]),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/mixed.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/mixed.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write when a UTF-16 file is malformed', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x00, 0xdc]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16-bad.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf16-bad.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('keeps the UTF-16 style when the sample ends on a surrogate boundary', async () => {
    const full = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('a'.repeat(4094), 'utf16le'),
      Buffer.from('\u{10000}', 'utf16le'),
    ]);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/utf16-boundary.txt', content: 'x\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to a literal write when a malformed sequence sits at the boundary of a BOM file', async () => {
    const full = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('a'.repeat(8192), 'utf8'),
      Buffer.from([0xc2, 0x61]),
    ]);
    expect(full.length).toBe(8197);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bom-boundary-bad.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/bom-boundary-bad.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('keeps the sampled style when a boundary sequence completes in a BOM file', async () => {
    const full = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('x\r\n'.repeat(2730), 'utf8'),
      Buffer.from([0xc2, 0xa9]),
    ]);
    expect(full.length).toBe(8195);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/bom-boundary-good.txt', content: 'a\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(Buffer.from(payload.subarray(3)).toString('utf8')).toBe('a\r\n');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to a literal write when the file ends in the lookahead tail with malformed bytes', async () => {
    const full = Buffer.concat([
      Buffer.from('a'.repeat(8196), 'utf8'),
      Buffer.from([0xc2, 0x61]),
    ]);
    expect(full.length).toBe(8198);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/tail-bad.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/tail-bad.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write for a complete file malformed at the sample boundary', async () => {
    const full = Buffer.concat([
      Buffer.from('a'.repeat(8191), 'utf8'),
      Buffer.from([0xc2, 0x61]),
    ]);
    expect(full.length).toBe(8193);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/boundary-bad.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/boundary-bad.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('adopts the sampled style for a complete file whose boundary sequence completes', async () => {
    const full = Buffer.concat([
      Buffer.from('x\r\n'.repeat(2730), 'utf8'),
      Buffer.from('q', 'utf8'),
      Buffer.from([0xc2, 0xa9]),
    ]);
    expect(full.length).toBe(8193);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/boundary-good.txt', content: 'a\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/boundary-good.txt', 'a\r\n');
  });

  it('falls back to a literal write for a complete UTF-16 file malformed at the boundary', async () => {
    const full = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('a'.repeat(4095), 'utf16le'),
      Buffer.from([0xd8]),
    ]);
    expect(full.length).toBe(8193);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16-boundary-bad.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf16-boundary-bad.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('keeps the UTF-16 style when the file continues past the sampled region', async () => {
    const full = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('a'.repeat(4095), 'utf16le'),
      Buffer.from('\u{10000}', 'utf16le'),
      Buffer.from('bbbb', 'utf8'),
    ]);
    expect(full.length).toBe(8200);
    const readBytes = vi.fn(async (_path: string, n?: number) =>
      full.subarray(0, n ?? full.length),
    );
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    await execute(tool, { path: '/tmp/utf16-long.txt', content: 'x\n' });

    expect(writeBytes).toHaveBeenCalledTimes(1);
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to a literal write for a complete file with malformed UTF-8', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0x61, 0xc2]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bad-utf8.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/bad-utf8.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write for a UTF-8 BOM file with malformed UTF-8', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xc2]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/bom-bad-utf8.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/bom-bad-utf8.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write for a complete UTF-16 file with a trailing half unit', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0xff, 0xfe, 0x61, 0x00, 0xd8]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16-odd.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf16-odd.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('falls back to a literal write for a complete UTF-16 file ending on a lone high surrogate', async () => {
    const readBytes = vi.fn(async () => Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x00, 0xd8]));
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({ readBytes, writeBytes });

    const result = await execute(tool, { path: '/tmp/utf16-lone-hi.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/utf16-lone-hi.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
    expect(result.output).toContain('Wrote 2 bytes');
  });

  it('treats an empty existing file like a new file (no BOM, no EOL rewrite)', async () => {
    const readBytes = vi.fn(async () => new Uint8Array());
    const { tool, writeText } = makeTool({ readBytes });

    await execute(tool, { path: '/tmp/empty-existing.txt', content: 'data\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/empty-existing.txt', 'data\n');
  });

  it('falls back to a plain overwrite when the existing file cannot be sampled', async () => {
    const readBytes = vi.fn(async () => {
      throw Object.assign(new Error('EISDIR: illegal operation on a directory'), {
        code: 'EISDIR',
      });
    });
    const { tool, writeText } = makeTool({ readBytes });

    const result = await execute(tool, { path: '/tmp/unsampled.txt', content: 'data\n' });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/tmp/unsampled.txt', 'data\n');
  });
});

describe('WriteTool sibling-style fallback', () => {
  function siblingFs(files: Record<string, Uint8Array>, targetPath: string, dir = '/tmp') {
    return {
      readdir: vi.fn(async (path: string) => {
        if (path !== dir) return [];
        return Object.keys(files).map((full) => ({
          name: full.slice(dir.length + 1),
          isFile: true,
          isDirectory: false,
        }));
      }),
      readBytes: vi.fn(async (path: string) => {
        if (path === targetPath) throw enoentError();
        const data = files[path];
        if (data !== undefined) return data;
        throw enoentError();
      }),
    };
  }

  it('inherits the dominant sibling line ending for a new file', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.from('x\r\ny\r\n', 'utf8'),
          '/tmp/b.txt': Buffer.from('x\r\n', 'utf8'),
          '/tmp/c.txt': Buffer.from('x\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\r\ny\r\n');
  });

  it('treats a domain-level not-found stat as a missing file and applies sibling conventions', async () => {
    const bomSibling = () => ({
      '/tmp/old.txt': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('v=1\n', 'utf8')]),
    });
    const remoteMissingStat = vi.fn(async () => {
      throw new HostFsError(OsFsErrors.codes.OS_FS_NOT_FOUND, 'stat failed: path does not exist');
    });

    const overwrite = makeTool({ ...siblingFs(bomSibling(), '/tmp/new.txt'), stat: remoteMissingStat });
    const overwriteResult = await execute(overwrite.tool, { path: '/tmp/new.txt', content: 'x\n' });
    expect(overwriteResult.isError).toBeFalsy();
    expect(overwrite.writeText).not.toHaveBeenCalled();
    const overwritePayload = overwrite.writeBytes.mock.calls[0]![1];
    expect([...overwritePayload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);

    const append = makeTool({ ...siblingFs(bomSibling(), '/tmp/new2.txt'), stat: remoteMissingStat });
    const appendResult = await execute(append.tool, { path: '/tmp/new2.txt', content: 'x\n', mode: 'append' });
    expect(appendResult.isError).toBeFalsy();
    expect(append.appendText).not.toHaveBeenCalled();
    const appendPayload = append.createExclusive.mock.calls[0]![1];
    expect([...appendPayload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('inherits a dominant CR-only sibling line ending for a new file', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.from('x\ry\r', 'utf8'),
          '/tmp/b.txt': Buffer.from('x\r', 'utf8'),
          '/tmp/c.txt': Buffer.from('x\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\ry\r');
  });

  it('ignores a CR cut off at the sibling sample boundary', async () => {
    const sibling = Buffer.from(`${'x'.repeat(4095)}\r\n${'y'.repeat(32)}`, 'utf8');
    const { tool, writeText } = makeTool({
      readdir: vi.fn(async () => [{ name: 'a.txt', isFile: true, isDirectory: false }]),
      readBytes: vi.fn(async (path: string, n?: number) => {
        if (path === '/tmp/a.txt') return sibling.subarray(0, n ?? sibling.length);
        throw enoentError();
      }),
    });

    await execute(tool, { path: '/tmp/b.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/b.txt', 'x\ny\n');
  });

  it('inherits a BOM only from same-extension siblings', async () => {
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({
      ...siblingFs(
        {
          '/tmp/a.h': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n', 'utf8')]),
          '/tmp/b.h': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('b\n', 'utf8')]),
          '/tmp/c.h': Buffer.from('c\n', 'utf8'),
        },
        '/tmp/d.h',
      ),
      writeBytes,
    });

    await execute(tool, { path: '/tmp/d.h', content: 'int x;\n' });

    expect(writeText).not.toHaveBeenCalled();
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('never inherits a BOM across file extensions', async () => {
    const { tool, writeText, writeBytes } = makeTool(
      siblingFs(
        {
          '/tmp/a.cpp': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n', 'utf8')]),
          '/tmp/b.cpp': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('b\n', 'utf8')]),
        },
        '/tmp/n.py',
      ),
    );

    await execute(tool, { path: '/tmp/n.py', content: 'print(1)\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/n.py', 'print(1)\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('drops a leading U+FEFF when same-extension siblings are BOM-less', async () => {
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({
      ...siblingFs(
        {
          '/tmp/a.h': Buffer.from('a\n', 'utf8'),
          '/tmp/b.h': Buffer.from('b\n', 'utf8'),
        },
        '/tmp/d.h',
      ),
      writeBytes,
    });

    await execute(tool, { path: '/tmp/d.h', content: '\uFEFFint x;\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.h', 'int x;\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('does not inherit line endings across file extensions', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.cpp': Buffer.from('x\r\n', 'utf8'),
          '/tmp/b.cpp': Buffer.from('y\r\n', 'utf8'),
        },
        '/tmp/n.md',
      ),
    );

    await execute(tool, { path: '/tmp/n.md', content: 'heading\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/n.md', 'heading\n');
  });

  it('keeps supplied line endings when siblings are tied', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.from('x\r\n', 'utf8'),
          '/tmp/b.txt': Buffer.from('x\n', 'utf8'),
        },
        '/tmp/c.txt',
      ),
    );

    await execute(tool, { path: '/tmp/c.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/c.txt', 'x\n');
  });


  it('skips binary siblings when sampling style', async () => {
    const { tool, writeText } = makeTool(
      siblingFs({ '/tmp/a.txt': Buffer.from([0x00, 0x0a, 0x0a, 0x00]) }, '/tmp/b.txt'),
    );

    await execute(tool, { path: '/tmp/b.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/b.txt', 'x\n');
  });

  it('writes UTF-16LE when same-extension siblings are predominantly UTF-16LE', async () => {
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({
      ...siblingFs(
        {
          '/tmp/a.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('x\r\n', 'utf16le')]),
          '/tmp/b.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('y\r\n', 'utf16le')]),
          '/tmp/c.txt': Buffer.from('z\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
      writeBytes,
    });

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).not.toHaveBeenCalled();
    const payload = writeBytes.mock.calls[0]![1];
    expect([...payload.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(Buffer.from(payload.subarray(2)).toString('utf16le')).toBe('x\r\ny\r\n');
  });

  it('reads BOM-less UTF-16 sibling line endings with the detected encoding', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.from('x\r\ny\r\n', 'utf16le'),
          '/tmp/b.txt': Buffer.from('z\r\n', 'utf16le'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\r\ny\r\n');
  });

  it('skips a UTF-16 sibling with an unpaired surrogate when voting style', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from('x\r\n', 'utf16le'),
            Buffer.from([0x00, 0xdc]),
          ]),
          '/tmp/b.txt': Buffer.from('y\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\ny\n');
  });

  it('skips a malformed BOM-less UTF-16 sibling when voting style', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.concat([Buffer.from('x\r\ny\r\n', 'utf16le'), Buffer.from([0x61])]),
          '/tmp/b.txt': Buffer.from('z\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\ny\n');
  });

  it('skips a complete UTF-8 sibling ending in a dangling lead byte', async () => {
    const { tool, writeText } = makeTool(
      siblingFs(
        {
          '/tmp/a.txt': Buffer.concat([Buffer.from('x\r\n', 'utf8'), Buffer.from([0xf0])]),
          '/tmp/b.txt': Buffer.from('y\n', 'utf8'),
        },
        '/tmp/d.txt',
      ),
    );

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\ny\n');
  });

  it('still votes for a sibling cut mid-sequence at the sample boundary', async () => {
    const sibling = Buffer.concat([
      Buffer.from('x\r\n'.repeat(1365), 'utf8'),
      Buffer.from('\u00e9\r\n', 'utf8'),
      Buffer.from('y'.repeat(32), 'utf8'),
    ]);
    const { tool, writeText } = makeTool({
      readdir: vi.fn(async () => [{ name: 'a.txt', isFile: true, isDirectory: false }]),
      readBytes: vi.fn(async (path: string, n?: number) => {
        if (path === '/tmp/a.txt') return sibling.subarray(0, n ?? sibling.length);
        throw enoentError();
      }),
    });

    await execute(tool, { path: '/tmp/d.txt', content: 'x\ny\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\r\ny\r\n');
  });

  it('skips UTF-32 siblings instead of inheriting a false UTF-16 style', async () => {
    const writeBytes = vi.fn(async (_path: string, _data: Uint8Array) => {});
    const { tool, writeText } = makeTool({
      ...siblingFs(
        {
          '/tmp/a.txt': Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x78, 0x00, 0x00, 0x00]),
        },
        '/tmp/d.txt',
      ),
      writeBytes,
    });

    await execute(tool, { path: '/tmp/d.txt', content: 'x\n' });

    expect(writeText).toHaveBeenCalledWith('/tmp/d.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });
});

describe('WriteTool append conventions', () => {
  function siblingFs(files: Record<string, Uint8Array>, targetPath: string, dir = '/tmp') {
    return {
      readdir: vi.fn(async (path: string) => {
        if (path !== dir) return [];
        return Object.keys(files).map((full) => ({
          name: full.slice(dir.length + 1),
          isFile: true,
          isDirectory: false,
        }));
      }),
      readBytes: vi.fn(async (path: string) => {
        if (path === targetPath) throw enoentError();
        const data = files[path];
        if (data !== undefined) return data;
        throw enoentError();
      }),
    };
  }

  const bomCrlfSibling = () =>
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\r\n', 'utf8')]);

  it('applies sibling style when append creates the file', async () => {
    const createExclusive = vi.fn(async (_path: string, _data: Uint8Array) => true);
    const { tool, appendText, writeText, writeBytes } = makeTool({
      ...siblingFs(
        { '/tmp/a.txt': bomCrlfSibling(), '/tmp/b.txt': bomCrlfSibling() },
        '/tmp/new.txt',
      ),
      createExclusive,
      stat: vi.fn(async () => {
        throw enoentError();
      }),
    });

    const result = await execute(tool, { path: '/tmp/new.txt', content: 'a\nb\n', mode: 'append' });

    expect(appendText).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(writeBytes).not.toHaveBeenCalled();
    const payload = createExclusive.mock.calls[0]![1];
    expect([...payload.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(Buffer.from(payload.subarray(3)).toString('utf8')).toBe('a\r\nb\r\n');
    expect(result.output).toContain(`Appended ${String(payload.length)} bytes`);
  });

  it('writes a plain new file when append creates it without any signal', async () => {
    const createExclusive = vi.fn(async (_path: string, _data: Uint8Array) => true);
    const { tool, writeText } = makeTool({
      createExclusive,
      stat: vi.fn(async () => {
        throw enoentError();
      }),
    });

    const result = await execute(tool, { path: '/tmp/new.txt', content: 'a\n', mode: 'append' });

    expect(writeText).not.toHaveBeenCalled();
    expect(createExclusive).toHaveBeenCalledWith(
      '/tmp/new.txt',
      Buffer.from('a\n', 'utf8'),
    );
    expect(result.output).toContain('Appended 2 bytes');
  });

  it('appends literally when an exclusive create loses the race to another writer', async () => {
    const createExclusive = vi.fn(async (_path: string, _data: Uint8Array) => false);
    const { tool, appendText, writeText } = makeTool({
      ...siblingFs({ '/tmp/a.txt': bomCrlfSibling() }, '/tmp/new.txt'),
      createExclusive,
      stat: vi.fn(async () => {
        throw enoentError();
      }),
    });

    const result = await execute(tool, { path: '/tmp/new.txt', content: 'a\n', mode: 'append' });

    expect(createExclusive).toHaveBeenCalledTimes(1);
    expect(appendText).toHaveBeenCalledWith('/tmp/new.txt', 'a\n');
    expect(writeText).not.toHaveBeenCalled();
    expect(result.output).toContain('Appended 2 bytes');
  });

  it('appends literally to an existing file regardless of sibling style', async () => {
    const { tool, appendText, writeBytes } = makeTool({
      ...siblingFs({ '/tmp/a.txt': bomCrlfSibling() }, '/tmp/missing.txt'),
      stat: vi.fn(async (path: string) =>
        path === '/tmp/existing.txt'
          ? { isFile: true, isDirectory: false, size: 10 }
          : { isFile: false, isDirectory: true, size: 0 },
      ),
    });

    await execute(tool, { path: '/tmp/existing.txt', content: 'x\n', mode: 'append' });

    expect(appendText).toHaveBeenCalledWith('/tmp/existing.txt', 'x\n');
    expect(writeBytes).not.toHaveBeenCalled();
  });
});
