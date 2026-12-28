import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { Error2, ErrorCodes } from '#/errors';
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
const MAX_BLOB_KEY_BYTES = 225;
const HASH_HEX_LENGTH = 16;
const FILE_ID_OFFSET = HASH_HEX_LENGTH + 1;
const SEPARATOR = '-';
const SAVED_KEY_PATTERN =
  /^[0-9a-f]{16}-(f_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([A-Za-z0-9_-]+)$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

const textDecoder = new TextDecoder();

type MetaPayload = [string, string, number, number, number | null];

interface LegacyIndexFile {
  readonly version: 1;
  readonly files: FileMeta[];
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

function encodeMeta(payload: MetaPayload): string {
  return brotliCompressSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64url');
}

function decodeMeta(encoded: string, fileId: string): FileMeta | undefined {
  if (!BASE64URL_PATTERN.test(encoded)) return undefined;
  try {
    const raw = brotliDecompressSync(Buffer.from(encoded, 'base64url'), { maxOutputLength: 65_536 });
    const parsed: unknown = JSON.parse(textDecoder.decode(raw));
    if (!Array.isArray(parsed) || parsed.length !== 5) return undefined;
    const fields: unknown[] = parsed;
    const [name, mediaType, size, createdAtMs, expiresAtMs] = fields;
    if (typeof name !== 'string' || typeof mediaType !== 'string') return undefined;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return undefined;
    if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs)) return undefined;
    if (
      expiresAtMs !== null &&
      (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs))
    ) {
      return undefined;
    }
    const meta: FileMeta = {
      id: fileId,
      name,
      media_type: mediaType,
      size,
      created_at: new Date(createdAtMs).toISOString(),
      expires_at: expiresAtMs === null ? undefined : new Date(expiresAtMs).toISOString(),
    };
    return isFileMeta(meta) ? meta : undefined;
  } catch {
    return undefined;
  }
}

function isExpired(meta: FileMeta, now: number): boolean {
  return meta.expires_at !== undefined && Date.parse(meta.expires_at) <= now;
}

function matchesSavedKey(key: string, fileId: string): boolean {
  const separatorIndex = FILE_ID_OFFSET + fileId.length;
  return (
    key.length > separatorIndex + 1 &&
    !key.includes('.tmp.') &&
    key[HASH_HEX_LENGTH] === SEPARATOR &&
    /^[0-9a-f]{16}$/.test(key.slice(0, HASH_HEX_LENGTH)) &&
    key.slice(FILE_ID_OFFSET, separatorIndex) === fileId &&
    key[separatorIndex] === SEPARATOR
  );
}

function encodedMetaOffset(fileId: string): number {
  return FILE_ID_OFFSET + fileId.length + 1;
}

function parseSavedKey(key: string): FileMeta | undefined {
  if (key.includes('.tmp.')) return undefined;
  const match = SAVED_KEY_PATTERN.exec(key);
  if (match === null) return undefined;
  const [, fileId, encoded] = match;
  if (fileId === undefined || encoded === undefined) return undefined;
  return decodeMeta(encoded, fileId);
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
      const hash = createHash('sha256');
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer | string, _encoding, callback) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.byteLength;
          hash.update(buf);
          callback(null, buf);
        },
      });
      await pipeline(source, meter, createWriteStream(tmpPath));

      const id = `f_${randomUUID()}`;
      const now = Date.now();
      const expiresAtMs =
        options.expiresInSec === undefined ? null : now + options.expiresInSec * 1000;
      const name = options.name ?? filename;
      const mediaType = options.mimeType ?? 'application/octet-stream';
      const meta: FileMeta = {
        id,
        name,
        media_type: mediaType,
        size,
        created_at: new Date(now).toISOString(),
        expires_at: expiresAtMs === null ? undefined : new Date(expiresAtMs).toISOString(),
      };
      const encodedMeta = encodeMeta([name, mediaType, size, now, expiresAtMs]);
      const finalKey = `${hash.digest('hex').slice(0, HASH_HEX_LENGTH)}${SEPARATOR}${id}${SEPARATOR}${encodedMeta}`;
      if (Buffer.byteLength(finalKey, 'utf8') > MAX_BLOB_KEY_BYTES) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'file name or media type is too long', {
          details: { nameLength: name.length },
        });
      }

      try {
        await this.blobs.putStream(BLOB_SCOPE, finalKey, createReadStream(tmpPath));
      } catch (error) {
        await this.blobs.delete(BLOB_SCOPE, finalKey).catch(() => undefined);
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
    const keys = await this.blobs.list(BLOB_SCOPE);
    const foundKey = keys.find((key) => matchesSavedKey(key, fileId));
    if (foundKey !== undefined) {
      const meta = decodeMeta(foundKey.slice(encodedMetaOffset(fileId)), fileId);
      if (meta === undefined) {
        throw fileNotFoundError(fileId);
      }
      if (isExpired(meta, Date.now())) {
        await this.blobs.delete(BLOB_SCOPE, foundKey).catch(() => undefined);
        throw fileNotFoundError(fileId);
      }
      if (!(await this.blobs.has(BLOB_SCOPE, foundKey))) {
        throw fileNotFoundError(fileId);
      }
      return {
        meta,
        stream: (range?: FileReadRange) =>
          Readable.from(this.blobs.getStream(BLOB_SCOPE, foundKey, range)),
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
    const keys = await this.blobs.list(BLOB_SCOPE);
    const foundKey = keys.find((key) => matchesSavedKey(key, fileId));
    if (foundKey !== undefined) {
      await this.blobs.delete(BLOB_SCOPE, foundKey);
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
    const keys = await this.blobs.list(BLOB_SCOPE);
    await Promise.all(
      keys.map(async (key) => {
        const meta = parseSavedKey(key);
        if (meta !== undefined && isExpired(meta, now)) {
          await this.blobs.delete(BLOB_SCOPE, key).catch(() => undefined);
        }
      }),
    );
  }
}
