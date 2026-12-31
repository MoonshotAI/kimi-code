import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { IBlobStore } from '#/persistence/interface/blobStore';
import {
  IFileService,
  fileNotFoundError,
  isFileId,
  type FileMeta,
  type FileReadRange,
  type GetResult,
  type SaveOptions,
} from './fileService';

const BLOB_SCOPE = 'files';
const INDEX_SCOPE = 'file';
const INDEX_KEY = 'index.json';
const PRUNE_INTERVAL_MS = 60_000;
const HEADER_READ_BYTES = 8_192;
const NEWLINE_BYTE = 0x0a;
const OPEN_BRACE_BYTE = 0x7b;

const textDecoder = new TextDecoder();

interface LegacyIndexFile {
  readonly version: 1;
  readonly files: FileMeta[];
}

interface HeaderMatch {
  readonly meta: FileMeta;
  readonly headerSize: number;
}

function isFileMeta(value: unknown): value is FileMeta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta['id'] === 'string' &&
    isFileId(meta['id']) &&
    typeof meta['name'] === 'string' &&
    typeof meta['media_type'] === 'string' &&
    typeof meta['size'] === 'number' &&
    Number.isSafeInteger(meta['size']) &&
    meta['size'] >= 0 &&
    typeof meta['created_at'] === 'string' &&
    (meta['expires_at'] === undefined || typeof meta['expires_at'] === 'string')
  );
}

function isExpired(meta: FileMeta, now: number): boolean {
  return meta.expires_at !== undefined && Date.parse(meta.expires_at) <= now;
}

async function readHeader(blobs: IBlobStore, fileId: string): Promise<HeaderMatch | undefined> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of blobs.getStream(BLOB_SCOPE, fileId, {
    start: 0,
    end: HEADER_READ_BYTES - 1,
  })) {
    chunks.push(chunk);
  }
  const prefix = Buffer.concat(chunks);
  if (prefix[0] !== OPEN_BRACE_BYTE) return undefined;
  const newlineIndex = prefix.indexOf(NEWLINE_BYTE);
  if (newlineIndex <= 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(
      textDecoder.decode(prefix.subarray(0, newlineIndex)),
    );
    if (!isFileMeta(parsed) || parsed.id !== fileId) return undefined;
    return { meta: parsed, headerSize: newlineIndex + 1 };
  } catch {
    return undefined;
  }
}

function payloadStream(
  blobs: IBlobStore,
  fileId: string,
  size: number,
  headerSize: number,
  range?: FileReadRange,
): Readable {
  if (range === undefined) {
    if (size === 0) return Readable.from([]);
    return Readable.from(
      blobs.getStream(BLOB_SCOPE, fileId, { start: headerSize, end: headerSize + size - 1 }),
    );
  }
  if (range.start < 0 || range.end < range.start || range.start >= size) {
    return Readable.from([]);
  }
  const end = Math.min(range.end, size - 1);
  return Readable.from(
    blobs.getStream(BLOB_SCOPE, fileId, { start: range.start + headerSize, end: end + headerSize }),
  );
}

export class FileServiceImpl implements IFileService {
  declare readonly _serviceBrand: undefined;

  private lastPruneAt = 0;

  constructor(@IBlobStore private readonly blobs: IBlobStore) {}

  async save(source: Readable, filename: string, options: SaveOptions = {}): Promise<FileMeta> {
    await this.pruneExpired().catch(() => undefined);

    const tmpDir = await mkdtemp(join(tmpdir(), 'kimi-file-save-'));
    const tmpPath = join(tmpDir, 'blob');
    try {
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer | string, _encoding, callback) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.byteLength;
          callback(null, buf);
        },
      });
      await pipeline(source, meter, createWriteStream(tmpPath));

      const id = `f_${randomUUID()}`;
      const now = Date.now();
      const expiresAt =
        options.expiresInSec === undefined
          ? undefined
          : new Date(now + options.expiresInSec * 1000).toISOString();
      const meta: FileMeta = {
        id,
        name: options.name ?? filename,
        media_type: options.mimeType ?? 'application/octet-stream',
        size,
        created_at: new Date(now).toISOString(),
        ...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
      };
      const header = Buffer.from(`${JSON.stringify(meta)}\n`, 'utf8');
      const body = async function* (): AsyncIterable<Uint8Array> {
        yield header;
        for await (const chunk of createReadStream(tmpPath)) {
          yield chunk as Uint8Array;
        }
      };

      try {
        await this.blobs.putStream(BLOB_SCOPE, id, body());
      } catch (error) {
        await this.blobs.delete(BLOB_SCOPE, id).catch(() => undefined);
        throw error;
      }
      return meta;
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async get(fileId: string): Promise<GetResult> {
    if (!isFileId(fileId)) {
      throw fileNotFoundError(fileId);
    }
    const header = await readHeader(this.blobs, fileId);
    if (header !== undefined) {
      const { meta, headerSize } = header;
      if (isExpired(meta, Date.now())) {
        await this.blobs.delete(BLOB_SCOPE, fileId).catch(() => undefined);
        throw fileNotFoundError(fileId);
      }
      return {
        meta,
        stream: (range?: FileReadRange) =>
          payloadStream(this.blobs, fileId, meta.size, headerSize, range),
      };
    }

    const legacy = await this.readLegacyMeta(fileId);
    if (legacy === undefined || isExpired(legacy, Date.now())) {
      throw fileNotFoundError(fileId);
    }
    if (!(await this.blobs.has(BLOB_SCOPE, fileId))) {
      throw fileNotFoundError(fileId);
    }
    return {
      meta: legacy,
      stream: (range?: FileReadRange) =>
        Readable.from(this.blobs.getStream(BLOB_SCOPE, fileId, range)),
    };
  }

  async delete(fileId: string): Promise<void> {
    if (!isFileId(fileId)) {
      throw fileNotFoundError(fileId);
    }
    if ((await readHeader(this.blobs, fileId)) !== undefined) {
      await this.blobs.delete(BLOB_SCOPE, fileId);
      return;
    }
    if ((await this.readLegacyMeta(fileId)) === undefined) {
      throw fileNotFoundError(fileId);
    }
    await this.blobs.delete(BLOB_SCOPE, fileId);
  }

  private async readLegacyMeta(fileId: string): Promise<FileMeta | undefined> {
    const raw = await this.blobs.get(INDEX_SCOPE, INDEX_KEY);
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(textDecoder.decode(raw)) as Partial<LegacyIndexFile> | null;
      if (!Array.isArray(parsed?.files)) return undefined;
      return parsed.files.find((entry) => isFileMeta(entry) && entry.id === fileId);
    } catch {
      return undefined;
    }
  }

  private async pruneExpired(): Promise<void> {
    const now = Date.now();
    if (now - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    const keys = await this.blobs.list(BLOB_SCOPE, 'f_');
    await Promise.all(
      keys.map(async (key) => {
        if (!isFileId(key)) return;
        const header = await readHeader(this.blobs, key).catch(() => undefined);
        if (header !== undefined && isExpired(header.meta, now)) {
          await this.blobs.delete(BLOB_SCOPE, key).catch(() => undefined);
        }
      }),
    );
  }
}
