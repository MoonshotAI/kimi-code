import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  type FileMeta,
  type GetResult,
  type IFileService,
  type ISessionMediaStore,
} from '@moonshot-ai/agent-core-v2';
import type { IHostFileSystem } from '@moonshot-ai/agent-core-v2/os/interface/hostFileSystem';
import type { EnvironmentPath } from '@moonshot-ai/agent-core-v2/environment/environment';

import {
  resolvePromptMediaFiles,
  resolvePromptSessionMediaRefs,
  type PromptAttachmentsTarget,
} from '../../src/lib/promptMedia';

function fakeEnvironmentFs() {
  const files = new Map<string, Uint8Array>();
  const removed: string[] = [];
  const put = (path: string, data: Uint8Array, mode: 'truncate' | 'append'): void => {
    const existing = files.get(path);
    files.set(
      path,
      mode === 'append' && existing !== undefined ? Buffer.concat([existing, data]) : data,
    );
  };
  const fs = {
    mkdir: async () => undefined,
    stat: async (path: string) => {
      const data = files.get(path);
      if (data === undefined) throw new Error(`no such file: ${path}`);
      return { isFile: true, isDirectory: false, size: data.byteLength };
    },
    writeBytes: async (path: string, data: Uint8Array | AsyncIterable<Uint8Array>) => {
      if (data instanceof Uint8Array) {
        put(path, data, 'truncate');
        return;
      }
      files.set(path, new Uint8Array(0));
      for await (const chunk of data) put(path, chunk, 'append');
    },
    remove: async (path: string) => {
      removed.push(path);
      files.delete(path);
    },
  } as unknown as IHostFileSystem;
  return { files, removed, fs };
}

const environmentPath: EnvironmentPath = {
  separator: '/',
  delimiter: ':',
  isAbsolute: (path) => path.startsWith('/'),
  join: (...paths) => paths.join('/'),
  relative: (_from, to) => to,
  resolve: (...paths) => paths.join('/'),
  basename: (path) => path.slice(path.lastIndexOf('/') + 1),
  dirname: (path) => path.slice(0, Math.max(path.lastIndexOf('/'), 0)),
};

interface FakeFileEntry {
  readonly meta: FileMeta;
  readonly chunks: readonly Uint8Array[] | AsyncIterable<Uint8Array>;
}

function fakeFileStore(entries: ReadonlyMap<string, FakeFileEntry>): IFileService {
  return {
    get: async (fileId: string): Promise<GetResult> => {
      const entry = entries.get(fileId);
      if (entry === undefined) throw new Error(`no such file: ${fileId}`);
      return { meta: entry.meta, stream: () => Readable.from(entry.chunks) };
    },
  } as unknown as IFileService;
}

function meta(id: string, name: string, size: number): FileMeta {
  return {
    id,
    name,
    media_type: 'application/octet-stream',
    size,
    created_at: new Date(0).toISOString(),
  };
}

function patternedBytes(size: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) data[index] = index % 251;
  return data;
}

function targetFor(fs: IHostFileSystem): PromptAttachmentsTarget {
  return { dir: '/remote/tmp/kimi-code/attachments', fs, path: environmentPath };
}

function expectStoredBytes(files: ReadonlyMap<string, Uint8Array>, path: string, expected: Uint8Array): void {
  const written = files.get(path);
  if (written === undefined) throw new Error(`nothing written to ${path}`);
  expect(written.byteLength).toBe(expected.byteLength);
  expect(Buffer.compare(Buffer.from(written), Buffer.from(expected))).toBe(0);
}

describe('resolvePromptMediaFiles with an environment attachments target', () => {
  it('preserves the contents of a large attachment', async () => {
    const size = 50 * 1024 * 1024;
    const data = patternedBytes(size);
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < size; offset += 3 * 1024 * 1024) {
      chunks.push(data.subarray(offset, offset + 3 * 1024 * 1024));
    }
    const store = fakeFileStore(
      new Map([['f_big', { meta: meta('f_big', 'big.bin', size), chunks }]]),
    );
    const fake = fakeEnvironmentFs();
    const result = await resolvePromptMediaFiles(
      [
        {
          type: 'file',
          file_id: 'f_big',
          name: 'big.bin',
          media_type: 'application/octet-stream',
          size,
        },
      ],
      store,
      '/cache',
      { resolveAttachmentsTarget: async () => targetFor(fake.fs) },
    );
    expect(result.attachments).toHaveLength(1);
    const target = result.attachments[0]!.path;
    expect(target).toBe('/remote/tmp/kimi-code/attachments/f_big-big.bin');
    expectStoredBytes(fake.files, target, data);
    expect(result.content[0]).toEqual({
      type: 'text',
      text: `Attached file "big.bin" (application/octet-stream, ${String(size)} bytes): ${target} — open it with the Read tool`,
    });
  });

  it('keeps a pre-existing staged file the failing call did not write', async () => {
    const data = patternedBytes(13);
    const store = fakeFileStore(
      new Map([['f_seed', { meta: meta('f_seed', 'seed.txt', data.byteLength), chunks: [data] }]]),
    );
    const fake = fakeEnvironmentFs();
    const target = '/remote/tmp/kimi-code/attachments/f_seed-seed.txt';
    fake.files.set(target, data);
    await expect(
      resolvePromptMediaFiles(
        [
          { type: 'file', file_id: 'f_seed', name: 'seed.txt', media_type: 'text/plain', size: data.byteLength },
          { type: 'file', file_id: 'f_missing', name: 'missing.txt', media_type: 'text/plain', size: 1 },
        ],
        store,
        '/cache',
        { resolveAttachmentsTarget: async () => targetFor(fake.fs) },
      ),
    ).rejects.toThrow('no such file: f_missing');
    expect(fake.removed).toEqual([]);
    expectStoredBytes(fake.files, target, data);
  });
});

const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

function memoryFileStore() {
  let seq = 0;
  const saved = new Map<string, { meta: FileMeta; bytes: Buffer }>();
  const store = {
    save: async (stream: AsyncIterable<Uint8Array>, name: string, opts?: { mimeType?: string }) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const id = `f_stage_${String(++seq)}`;
      const fileMeta: FileMeta = {
        id,
        name,
        media_type: opts?.mimeType ?? 'application/octet-stream',
        size: bytes.length,
        created_at: new Date(0).toISOString(),
      };
      saved.set(id, { meta: fileMeta, bytes });
      return fileMeta;
    },
    get: async (fileId: string): Promise<GetResult> => {
      const entry = saved.get(fileId);
      if (entry === undefined) throw new Error(`no such file: ${fileId}`);
      return { meta: entry.meta, stream: () => Readable.from([entry.bytes]) };
    },
    delete: async (fileId: string) => {
      saved.delete(fileId);
    },
  } as unknown as IFileService;
  return { saved, store };
}

function memorySessionMediaStore(options: { failMaterialize?: boolean } = {}) {
  const entries = new Map<string, { name: string; mediaType: string; bytes: Buffer }>();
  const store = {
    open: async (fileId: string) => {
      const entry = entries.get(fileId);
      if (entry === undefined) return undefined;
      return {
        name: entry.name,
        mediaType: entry.mediaType,
        size: entry.bytes.length,
        stream: () => Readable.from([entry.bytes]),
      };
    },
    materialize: async (input: {
      fileId: string;
      name: string;
      mimeType: string;
      stream: () => NodeJS.ReadableStream;
    }) => {
      if (options.failMaterialize) throw new Error('disk write failed');
      const chunks: Buffer[] = [];
      for await (const chunk of input.stream()) chunks.push(Buffer.from(chunk as Uint8Array));
      entries.set(input.fileId, {
        name: input.name,
        mediaType: input.mimeType,
        bytes: Buffer.concat(chunks),
      });
      return `/session/media/${input.fileId}`;
    },
  } as unknown as ISessionMediaStore;
  return { entries, store };
}

describe('KAP base64 session media availability', () => {
  it('materializes base64 images into SessionMediaStore before enqueue so queued resubmissions succeed', async () => {
    const staged = memoryFileStore();
    const sessionMedia = memorySessionMediaStore();
    const prepared = await resolvePromptMediaFiles(
      [
        {
          type: 'image',
          source: { kind: 'base64', media_type: 'image/png', data: PNG_1X1_BASE64 },
          name: 'queued.png',
        },
      ],
      staged.store,
      '/cache',
      {},
    );
    await prepared.materializeToSession(sessionMedia.store);

    const fileId = [...staged.saved.keys()][0]!;
    expect(sessionMedia.entries.has(fileId)).toBe(true);

    const resubmitted = await resolvePromptSessionMediaRefs(
      [{ type: 'image', source: { kind: 'session_media', file_id: fileId } }],
      sessionMedia.store,
    );
    expect(resubmitted).toEqual([
      { type: 'image', source: { kind: 'session_media', file_id: fileId }, name: 'queued.png' },
    ]);

    await prepared.discard();
    expect(staged.saved.has(fileId)).toBe(false);
  });

  it('retains the staged upload as a readable fallback when SessionMediaStore materialization fails', async () => {
    const staged = memoryFileStore();
    const failingSessionMedia = memorySessionMediaStore({ failMaterialize: true });
    const prepared = await resolvePromptMediaFiles(
      [
        {
          type: 'image',
          source: { kind: 'base64', media_type: 'image/png', data: PNG_1X1_BASE64 },
          name: 'fallback.png',
        },
      ],
      staged.store,
      '/cache',
      {},
    );
    await prepared.materializeToSession(failingSessionMedia.store);
    const fileId = [...staged.saved.keys()][0]!;
    expect(failingSessionMedia.entries.has(fileId)).toBe(false);

    await prepared.discard();
    expect(staged.saved.has(fileId)).toBe(true);

    const resubmitted = await resolvePromptSessionMediaRefs(
      [{ type: 'image', source: { kind: 'session_media', file_id: fileId } }],
      failingSessionMedia.store,
      staged.store,
    );
    expect(resubmitted).toEqual([
      { type: 'image', source: { kind: 'session_media', file_id: fileId }, name: 'fallback.png' },
    ]);
  });
});
