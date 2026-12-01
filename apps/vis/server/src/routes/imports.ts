import { Hono } from 'hono';

import { KIMI_CODE_HOME } from '../config';
import { importSessionZip } from '../lib/import-store';
import { ZipImportError } from '../lib/zip-import';

const MAX_ZIP_BYTES = 500 * 1024 * 1024;

class UploadTooLargeError extends Error {}

/** Pull the request body chunk by chunk and stop as soon as it exceeds
 *  `limit`, so an oversized upload is rejected without ever being buffered
 *  whole in memory. */
async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Buffer> {
  if (body === null) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > limit) {
        // Stop pulling: nothing more of this upload is read into memory.
        await reader.cancel().catch(() => undefined);
        throw new UploadTooLargeError();
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export function importsRoute(home: string = KIMI_CODE_HOME, maxZipBytes = MAX_ZIP_BYTES): Hono {
  const r = new Hono();

  r.post('/', async (c) => {
    const declared = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > maxZipBytes) {
      return c.json({ error: 'zip is too large', code: 'BAD_REQUEST' }, 400);
    }
    const name = c.req.query('name') ?? null;
    let buffer: Buffer;
    try {
      buffer = await readBoundedBody(c.req.raw.body, maxZipBytes);
    } catch (error) {
      if (error instanceof UploadTooLargeError) {
        return c.json({ error: 'zip is too large', code: 'BAD_REQUEST' }, 400);
      }
      return c.json({ error: 'could not read upload body', code: 'BAD_REQUEST' }, 400);
    }
    if (buffer.length === 0) {
      return c.json({ error: 'empty upload', code: 'BAD_REQUEST' }, 400);
    }
    try {
      const meta = await importSessionZip(home, buffer, name, new Date());
      return c.json({ sessionId: meta.importId, importMeta: meta });
    } catch (error) {
      if (error instanceof ZipImportError) {
        return c.json({ error: error.message, code: 'BAD_REQUEST' }, 400);
      }
      return c.json({ error: (error as Error).message, code: 'READ_ERROR' }, 500);
    }
  });

  return r;
}
