import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as posixPath from 'node:path/posix';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubWorkspaceContext } from '../../../session/workspaceContext/stub-workspace-context';
import { stubAgentEnvironment } from '../../../environment/stubs';
import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { type EditInput, EditInputSchema } from '#/agent/tools/edit/edit';
import { EditTool } from '#/agent/tools/edit/editTool';
import { IFileEditService } from '#/app/edit/fileEdit';
import { FileEditService } from '#/app/edit/fileEditService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { Environment } from '#/environment/environment';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import {
  prepareNativeTool,
  runNativeTool,
  type NativeToolRunResult,
} from '../../../tools/fixtures/execute-tool';

const signal = new AbortController().signal;
const PERMISSIVE_WORKSPACE = stubWorkspaceContext('/');

let disposables: DisposableStore;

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

function createSpiedEditFs(
  options: {
    content?: string;
    bom?: boolean;
    strictTextReads?: boolean;
    readBytes?: ReturnType<typeof vi.fn>;
    readText?: ReturnType<typeof vi.fn>;
    writeText?: ReturnType<typeof vi.fn>;
    writeBytes?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const body = Buffer.from(options.content ?? '', 'utf8');
  const readBytes =
    options.readBytes ??
    vi.fn(async (_path: string, n?: number) =>
      (options.bom === true ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body).subarray(
        0,
        n ?? Number.MAX_SAFE_INTEGER,
      ),
    );
  const readText = options.readText ?? vi.fn(async () => options.content ?? '');
  const writeText = options.writeText ?? vi.fn(async () => undefined);
  const writeBytes = options.writeBytes ?? vi.fn(async () => undefined);
  const stat = vi.fn(async () => ({ isFile: true, isDirectory: false, size: 0 }));
  const fs = {
    readBytes,
    readText,
    writeText,
    writeBytes,
    stat,
    strictTextReads: options.strictTextReads ?? true,
  } as unknown as IHostFileSystem;
  return { fs, readBytes, readText, writeText, writeBytes };
}

function buildTool(
  fs: IHostFileSystem,
  env: IHostEnvironment,
  workspace: ISessionWorkspaceContext,
  appFs: IHostFileSystem = fs,
): EditTool {
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      reg.defineInstance(IHostFileSystem, appFs);
      reg.defineInstance(IHostEnvironment, env);
      reg.defineInstance(ISessionWorkspaceContext, workspace);
      reg.define(IFileEditService, FileEditService);
    },
  });
  const environmentValue = {
    identity: { environmentId: 'local', generation: 'test' },
    capabilities: new Set(['fs'] as const),
    host: env,
    path: posixPath,
    workspace: { mapRoots: (roots: { workDir: string; additionalDirs?: readonly string[] }) => roots },
    fs,
    status: 'ready',
    onDidChangeStatus: () => ({ dispose: () => {} }),
    dispose: () => {},
  } as unknown as Environment;
  const environment = stubAgentEnvironment(environmentValue);
  return new EditTool(ix.get(IFileEditService), environment, workspace);
}

async function execute(tool: EditTool, args: EditInput): Promise<NativeToolRunResult> {
  return runNativeTool(tool, { turnId: 0, toolCallId: 'call_edit', args, signal });
}

describe('EditTool', () => {
  beforeEach(() => {
    disposables = new DisposableStore();
  });
  afterEach(() => {
    disposables.dispose();
  });

  it('exposes before/after on the file_io display so the approval panel can render a diff', async () => {
    const tool = buildTool(createSpiedEditFs().fs, createTestEnv(), PERMISSIVE_WORKSPACE);
    const preparation = await prepareNativeTool(tool, {
      path: '/tmp/foo.ts',
      old_string: 'a\nb\nc',
      new_string: 'a\nB\nc',
    });
    if (preparation?.type !== 'execute') {
      throw new TypeError('expected executable preparation');
    }
    expect(preparation.prepared.display).toEqual({
      kind: 'file_io',
      operation: 'edit',
      path: '/tmp/foo.ts',
      before: 'a\nb\nc',
      after: 'a\nB\nc',
    });
  });

  it('declares readWriteFile access for the edited path', async () => {
    const tool = buildTool(createSpiedEditFs().fs, createTestEnv(), PERMISSIVE_WORKSPACE);
    const preparation = await prepareNativeTool(tool, {
      path: '/tmp/foo.ts',
      old_string: 'a',
      new_string: 'b',
    });
    if (preparation?.type !== 'execute') {
      throw new TypeError('expected executable preparation');
    }
    expect(preparation.prepared.accesses).toEqual([
      { kind: 'file', operation: 'readwrite', path: '/tmp/foo.ts' },
    ]);
  });

  it('exposes current metadata and schema', () => {
    const tool = buildTool(createSpiedEditFs().fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    expect(tool.name).toBe('Edit');
    expect(tool.parameters).toMatchObject({
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
      },
    });
    expect(
      EditInputSchema.safeParse({
        path: '/tmp/a.txt',
        old_string: 'old',
        new_string: 'new',
      }).success,
    ).toBe(true);
    expect(
      EditInputSchema.safeParse({
        path: '/tmp/a.txt',
        old_string: '',
        new_string: 'new',
      }).success,
    ).toBe(false);
  });

  it('replaces a unique first occurrence and writes the updated content', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha beta',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', 'alpha gamma');
  });

  it('executes against the selected environment filesystem instead of the App filesystem', async () => {
    const environmentWrite = vi.fn().mockResolvedValue(undefined);
    const { fs: environmentFs } = createSpiedEditFs({
      content: 'environment content',
      writeText: environmentWrite,
    });
    const appReadBytes = vi.fn().mockRejectedValue(new Error('App filesystem bypass'));
    const appReadText = vi.fn().mockRejectedValue(new Error('App filesystem bypass'));
    const appWrite = vi.fn().mockRejectedValue(new Error('App filesystem bypass'));
    const { fs: appFs } = createSpiedEditFs({
      readBytes: appReadBytes,
      readText: appReadText,
      writeText: appWrite,
    });
    const tool = buildTool(environmentFs, createTestEnv(), PERMISSIVE_WORKSPACE, appFs);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'content',
      new_string: 'generation',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(environmentWrite).toHaveBeenCalledWith('/tmp/a.txt', 'environment generation');
    expect(appReadBytes).not.toHaveBeenCalled();
    expect(appReadText).not.toHaveBeenCalled();
    expect(appWrite).not.toHaveBeenCalled();
  });

  it('expands leading tilde paths using the kaos home directory', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs, readBytes, readText } = createSpiedEditFs({ content: 'alpha beta', writeText });
    const tool = buildTool(fs, createTestEnv('/home/test'), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '~/notes/today.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(readBytes).toHaveBeenCalledWith('/home/test/notes/today.txt', 8192);
    expect(readText).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith('/home/test/notes/today.txt', 'alpha gamma');
  });

  it('treats replacement dollar sequences literally for single edits', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha beta gamma',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'beta',
      new_string: "$& $$ $` $'",
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', "alpha $& $$ $` $' gamma");
  });

  it('treats replacement dollar sequences literally for replace_all edits', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'a b a',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'a',
      new_string: '$&',
      replace_all: true,
    });

    expect(result.output).toContain('Replaced 2 occurrences');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', '$& b $&');
  });

  it('matches pure CRLF files through the LF model view and writes back CRLF', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha\r\nbeta\r\ngamma\r\n',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'alpha\nbeta',
      new_string: 'one\ntwo',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', 'one\r\ntwo\r\ngamma\r\n');
  });

  it('does not double carriage returns when editing pure CRLF files', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha\r\nbeta\r\n',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'alpha\nbeta',
      new_string: 'one\r\ntwo',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', 'one\r\ntwo\r\n');
  });

  it('keeps mixed line ending files on the raw exact path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha\r\nbeta\ngamma\r\n',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'alpha\nbeta',
      new_string: 'one\ntwo',
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('old_string not found');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('allows exact raw edits in mixed line ending files without normalizing the rest', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha\r\nbeta\ngamma\r\n',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'alpha\r\nbeta',
      new_string: 'one\r\ntwo',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', 'one\r\ntwo\ngamma\r\n');
  });

  it('replace_all replaces every occurrence', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'a b a',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'a',
      new_string: 'x',
      replace_all: true,
    });

    expect(result.output).toContain('Replaced 2 occurrences');
    expect(writeText).toHaveBeenCalledWith('/tmp/a.txt', 'x b x');
  });

  it('rejects no-op edits before file I/O', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs, readBytes } = createSpiedEditFs({ content: 'same', writeText });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'same',
      new_string: 'same',
      replace_all: true,
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('No changes to make');
    expect(readBytes).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('errors when old_string is missing', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha beta',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'delta',
      new_string: 'gamma',
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('old_string not found');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('errors when old_string is not unique and replace_all is false', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'same same',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/a.txt',
      old_string: 'same',
      new_string: 'other',
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('not unique');
    expect(result.output).toContain('set replace_all=true');
    expect(result.output).toContain('include more surrounding context');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects relative traversal edits before reading', async () => {
    const { fs, readBytes } = createSpiedEditFs({ content: 'secret' });
    const tool = buildTool(fs, createTestEnv(), stubWorkspaceContext('/workspace/project'));

    const result = await execute(tool, {
      path: '../outside.txt',
      old_string: 'secret',
      new_string: 'x',
    });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('absolute path');
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('replaces unicode strings (CJK) and round-trips the surrounding text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'Hello 世界! café',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/u.txt',
      old_string: '世界',
      new_string: '地球',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/u.txt', 'Hello 地球! café');
  });

  it('leaves the file byte-identical when old_string is not present', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = 'Hello world!';
    const { fs } = createSpiedEditFs({
      content: original,
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/n.txt',
      old_string: 'notfound',
      new_string: 'replacement',
    });

    expect(result.isError).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('errors with an is-not-a-file phrasing when the path resolves to a directory', async () => {
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn().mockRejectedValue(
        Object.assign(new Error('EISDIR: illegal operation on a directory'), {
          code: 'EISDIR',
        }),
      ),
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/dir',
      old_string: 'old',
      new_string: 'new',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a file');
  });

  it('maps a HostFsError-wrapped EISDIR to the is-not-a-file phrasing', async () => {
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn().mockRejectedValue(
        new HostFsError(OsFsErrors.codes.OS_FS_IS_DIRECTORY, 'read failed: path is a directory', {
          details: { path: '/tmp/dir', op: 'read', errno: 'EISDIR' },
          cause: Object.assign(new Error('EISDIR: illegal operation on a directory'), {
            code: 'EISDIR',
          }),
        }),
      ),
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/dir',
      old_string: 'old',
      new_string: 'new',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a file');
  });

  it('replaces a substring with an empty new_string (deletion)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'Hello world!',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/e.txt',
      old_string: 'world',
      new_string: '',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/e.txt', 'Hello !');
  });

  it('allows absolute edits outside the workspace under default policy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'old content',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), stubWorkspaceContext('/workspace'));

    const result = await execute(tool, {
      path: '/tmp/outside.txt',
      old_string: 'old',
      new_string: 'new',
    });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/tmp/outside.txt', 'new content');
  });

  it('allows absolute edits to a sibling dir that merely shares the work-dir prefix', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'content',
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), stubWorkspaceContext('/workspace'));

    const result = await execute(tool, {
      path: '/workspace-sneaky/test.txt',
      old_string: 'content',
      new_string: 'new',
    });

    expect(result.isError).toBeFalsy();
    expect(writeText).toHaveBeenCalledWith('/workspace-sneaky/test.txt', 'new');
  });

  it.each([
    { hasBom: true, lineEndingName: 'LF', lineEnding: '\n' },
    { hasBom: false, lineEndingName: 'LF', lineEnding: '\n' },
    { hasBom: true, lineEndingName: 'CRLF', lineEnding: '\r\n' },
    { hasBom: false, lineEndingName: 'CRLF', lineEnding: '\r\n' },
  ])('preserves UTF-8 BOM presence when editing: $hasBom with $lineEndingName', async ({ hasBom, lineEnding }) => {
    const dir = await mkdtemp(join(tmpdir(), 'edit-bom-'));
    const file = join(dir, 'sample.txt');
    const bom = hasBom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0);
    const original = Buffer.concat([bom, Buffer.from(`a${lineEnding}b${lineEnding}`)]);
    const expected = Buffer.concat([bom, Buffer.from(`a${lineEnding}c${lineEnding}`)]);
    await writeFile(file, original);
    try {
      const service = new FileEditService(new HostFileSystem());
      const result = await service.edit({
        path: file,
        displayPath: file,
        old_string: 'b',
        new_string: 'c',
        replace_all: false,
      });

      expect(result).toEqual({ ok: true, count: 1 });
      expect(Buffer.compare(await readFile(file), expected)).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects editing a non-UTF-8 file and leaves its bytes untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'edit-strict-'));
    const file = join(dir, 'sample.txt');
    const original = Buffer.from([0x68, 0x69, 0x20, 0xff, 0x0a, 0x66, 0x6f, 0x6f]);
    await writeFile(file, original);
    try {
      const service = new FileEditService(new HostFileSystem());
      const result = await service.edit({
        path: file,
        displayPath: file,
        old_string: 'foo',
        new_string: 'bar',
        replace_all: false,
      });

      expect(result.ok).toBe(false);
      const after = await readFile(file);
      expect(Buffer.compare(after, original)).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves a UTF-8 BOM across edits without exposing it to matching', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha beta',
      bom: true,
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/bom.txt', '\uFEFFalpha gamma');
  });

  it('preserves a UTF-8 BOM together with the CRLF line ending style', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha\r\nbeta\r\n',
      bom: true,
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom-crlf.txt',
      old_string: 'alpha\nbeta',
      new_string: 'one\ntwo',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/bom-crlf.txt', '\uFEFFone\r\ntwo\r\n');
  });

  it('does not double the BOM when the text source already returns one', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      bom: true,
      content: 'alpha beta',
      strictTextReads: false,
      readText: vi.fn(async () => '\uFEFFalpha beta'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom.txt',
      old_string: 'alpha',
      new_string: 'one',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/bom.txt', '\uFEFFone beta');
  });

  it('rejects a complete UTF-8 BOM file ending in a partial sequence even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xc2])),
      readText: vi.fn(async () => 'a'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom-partial.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects a file whose invalid bytes sit within the probe window even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () =>
        Buffer.concat([Buffer.from('a'.repeat(600), 'utf8'), Buffer.from([0xff])]),
      ),
      readText: vi.fn(async () => 'a'.repeat(600) + '\uFFFD'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/late-invalid.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects a file whose invalid bytes sit past the probe window when the strict text read fails', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const full = Buffer.concat([Buffer.from('a'.repeat(9000), 'utf8'), Buffer.from([0xff])]);
    const { fs, readBytes } = createSpiedEditFs({
      readBytes: vi.fn(async (_path: string, n?: number) => full.subarray(0, n ?? full.length)),
      readText: vi.fn(async () => {
        throw new HostFsError(
          OsFsErrors.codes.OS_FS_UNKNOWN,
          'read failed: unrecognized filesystem error',
          { cause: new TypeError('The encoded data was not valid for encoding utf-8') },
        );
      }),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/past-window-invalid.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(readBytes).toHaveBeenCalledWith('/tmp/past-window-invalid.txt', 8192);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('validates the complete on-disk payload when the text source does not decode strictly', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const full = Buffer.concat([Buffer.from('a'.repeat(9000), 'utf8'), Buffer.from([0xff])]);
    const readBytes = vi.fn(async (_path: string, n?: number) => full.subarray(0, n ?? full.length));
    const { fs } = createSpiedEditFs({
      strictTextReads: false,
      readBytes,
      readText: vi.fn(async () => 'a'.repeat(9000)),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/lossy-source-invalid.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(readBytes).toHaveBeenCalledWith('/tmp/lossy-source-invalid.txt', undefined);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('edits through the text source when the BOM probe finds nothing on disk', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      content: 'alpha beta',
      readBytes: vi.fn(async () => {
        throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
      }),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/buffer.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/buffer.txt', 'alpha gamma');
  });

  it('edits a UTF-16LE file in place, preserving the BOM and encoding', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const writeBytes = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(
        async () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('$Value = 1\n', 'utf16le')]),
      ),
      readText: vi.fn(async () => '$Value = 1\n'),
      writeText,
      writeBytes,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf16.txt',
      old_string: '$Value',
      new_string: '$Number',
    });

    expect(result.isError).not.toBe(true);
    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).not.toHaveBeenCalled();
    const payload = writeBytes.mock.calls[0]![1] as Uint8Array;
    expect([...payload.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(Buffer.from(payload.subarray(2)).toString('utf16le')).toBe('$Number = 1\n');
  });

  it('edits a UTF-16BE file in place, preserving the BOM and encoding', async () => {
    const swapToBe = (le: Buffer) => {
      const be = Buffer.from(le);
      for (let i = 0; i + 1 < be.length; i += 2) {
        const high = be[i]!;
        be[i] = be[i + 1]!;
        be[i + 1] = high;
      }
      return be;
    };
    const writeBytes = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.concat([Buffer.from([0xfe, 0xff]), swapToBe(Buffer.from('alpha\n', 'utf16le'))])),
      readText: vi.fn(async () => 'alpha\n'),
      writeBytes,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf16be.txt',
      old_string: 'alpha',
      new_string: 'beta',
    });

    expect(result.isError).not.toBe(true);
    expect(writeBytes.mock.calls[0]![0]).toBe('/tmp/utf16be.txt');
    const payload = writeBytes.mock.calls[0]![1] as Uint8Array;
    expect([...payload.subarray(0, 2)]).toEqual([0xfe, 0xff]);
    expect(new TextDecoder('utf-16be').decode(payload.subarray(2))).toBe('beta\n');
  });

  it('rejects a malformed UTF-16LE file without writing anything', async () => {
    const writeBytes = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () =>
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\n', 'utf16le'), Buffer.from([0x00, 0xdc])]),
      ),
      readText: vi.fn(async () => 'a\r\n'),
      writeBytes,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf16-bad.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a valid UTF-16 text file');
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('rejects a UTF-16LE file when text reads may hold unsaved client changes', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const writeBytes = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      strictTextReads: false,
      readBytes: vi.fn(
        async () => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('$Value = 1\n', 'utf16le')]),
      ),
      readText: vi.fn(async () => '$Unsaved = 2\n'),
      writeText,
      writeBytes,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf16-client.txt',
      old_string: '$Value',
      new_string: '$Number',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('UTF-16');
    expect(result.output).toContain('iconv');
    expect(writeText).not.toHaveBeenCalled();
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('rejects a BOM-less UTF-16LE file even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.from('$Value = 1\n', 'utf16le')),
      readText: vi.fn(async () => '$Value = 1\n'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf16-nobom.txt',
      old_string: '$Value',
      new_string: '$Number',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects a UTF-8 BOM file whose body is binary even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0xd8])),
      readText: vi.fn(async () => 'a'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom-binary.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects a UTF-8 BOM glued onto UTF-16 bytes even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () =>
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n', 'utf16le')]),
      ),
      readText: vi.fn(async () => 'a\n'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/bom-utf16.txt',
      old_string: 'a',
      new_string: 'b',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('edits BOM-less UTF-16 bytes that are also valid UTF-8 as a UTF-8 file', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.from('你好世界', 'utf16le')),
      readText: vi.fn(async () => '`O}Y\u0016NLu'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/ambig.txt',
      old_string: 'NLu',
      new_string: 'NLx',
    });

    expect(result.output).toContain('Replaced 1 occurrence');
    expect(writeText).toHaveBeenCalledWith('/tmp/ambig.txt', '`O}Y\u0016NLx');
  });

  it('edits a real UTF-8 BOM file on disk and keeps the BOM', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'edit-bom-'));
    const file = join(dir, 'sample.ps1');
    const original = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('# 中文注释\n$Value = 1\n', 'utf8'),
    ]);
    await writeFile(file, original);
    try {
      const service = new FileEditService(new HostFileSystem());
      const result = await service.edit({
        path: file,
        displayPath: file,
        old_string: '$Value = 1',
        new_string: '$Value = 2',
        replace_all: false,
      });

      expect(result.ok).toBe(true);
      const after = await readFile(file);
      expect([...after.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(after.indexOf(0xef)).toBe(0);
      expect(after.toString('utf8')).toBe('\uFEFF# 中文注释\n$Value = 2\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('edits a UTF-16LE BOM file on disk and re-encodes it as UTF-16LE', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'edit-utf16-'));
    const file = join(dir, 'sample.txt');
    const original = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('$Value = 1\n', 'utf16le'),
    ]);
    await writeFile(file, original);
    try {
      const service = new FileEditService(new HostFileSystem());
      const result = await service.edit({
        path: file,
        displayPath: file,
        old_string: '$Value',
        new_string: '$Number',
        replace_all: false,
      });

      expect(result).toMatchObject({ ok: true, count: 1 });
      const after = await readFile(file);
      expect([...after.subarray(0, 2)]).toEqual([0xff, 0xfe]);
      expect(Buffer.from(after.subarray(2)).toString('utf16le')).toBe('$Number = 1\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects a UTF-32BE file even when the text source decodes it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { fs } = createSpiedEditFs({
      readBytes: vi.fn(async () => Buffer.from([0x00, 0x00, 0xfe, 0xff])),
      readText: vi.fn(async () => '$Value = 1\n'),
      writeText,
    });
    const tool = buildTool(fs, createTestEnv(), PERMISSIVE_WORKSPACE);

    const result = await execute(tool, {
      path: '/tmp/utf32.txt',
      old_string: '$Value',
      new_string: '$Number',
    });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('is not a UTF-8 text file');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('rejects editing a UTF-32BE BOM file and leaves its bytes untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'edit-utf32-'));
    const file = join(dir, 'sample.txt');
    const original = Buffer.from([0x00, 0x00, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x61]);
    await writeFile(file, original);
    try {
      const service = new FileEditService(new HostFileSystem());
      const result = await service.edit({
        path: file,
        displayPath: file,
        old_string: 'a',
        new_string: 'b',
        replace_all: false,
      });

      expect(result.ok).toBe(false);
      const after = await readFile(file);
      expect(Buffer.compare(after, original)).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
