import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_MAX_STDIO_MESSAGE_BYTES,
  MAX_STDIO_MESSAGE_BYTES,
  StdioMessageTooLargeError,
  StdioReadBuffer,
} from '#/mcpCore/stdio-read-buffer';

function responseLine(id: number, text: string): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text }] },
  });
}

function expectedResponse(id: number, text: string): unknown {
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text }] },
  };
}

function frameWithLineBytes(lineBytes: number, eol = '\n'): { readonly frame: Buffer; readonly text: string } {
  const prefix = '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"';
  const suffix = '"}]}}';
  const text = 'a'.repeat(lineBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix));
  return { frame: Buffer.from(`${prefix}${text}${suffix}${eol}`, 'utf8'), text };
}

function drain(buffer: StdioReadBuffer): unknown[] {
  const messages: unknown[] = [];
  while (true) {
    const message = buffer.readMessage();
    if (message === null) return messages;
    messages.push(message);
  }
}

describe('StdioReadBuffer', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_STDIO_MESSAGE_BYTES + 1])(
    'rejects an invalid byte limit %s',
    (limit) => {
      expect(() => new StdioReadBuffer(limit)).toThrow(RangeError);
    },
  );

  it('parses multiple messages from one chunk and releases all bytes', () => {
    const buffer = new StdioReadBuffer();
    const chunk = Buffer.from(`${responseLine(1, 'one')}\n${responseLine(2, 'two')}\n`);
    buffer.append(chunk);
    expect(drain(buffer)).toEqual([expectedResponse(1, 'one'), expectedResponse(2, 'two')]);
    expect(buffer.readMessage()).toBeNull();
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('parses CRLF and multi-byte UTF-8 messages across every two-chunk split point', () => {
    const unicode = '中文工具🚀 café €';
    const bytes = Buffer.from(
      `${responseLine(1, unicode)}\r\n${responseLine(2, '🎉🎉🎉')}\r\n${responseLine(3, 'tail')}\r\n`,
      'utf8',
    );
    const expected = [
      expectedResponse(1, unicode),
      expectedResponse(2, '🎉🎉🎉'),
      expectedResponse(3, 'tail'),
    ];
    for (let split = 0; split <= bytes.length; split++) {
      const buffer = new StdioReadBuffer();
      buffer.append(bytes.subarray(0, split));
      const first = drain(buffer);
      buffer.append(bytes.subarray(split));
      expect([...first, ...drain(buffer)]).toEqual(expected);
      expect(buffer.bufferedBytes).toBe(0);
    }
  });

  it('parses byte-by-byte chunks interleaved with empty chunks', () => {
    const unicode = '逐字节🚀中文';
    const bytes = Buffer.from(`${responseLine(7, unicode)}\r\n`, 'utf8');
    const buffer = new StdioReadBuffer();
    const received: unknown[] = [];
    for (const byte of bytes) {
      buffer.append(Buffer.alloc(0));
      buffer.append(Buffer.from([byte]));
      received.push(...drain(buffer));
    }
    expect(received).toEqual([expectedResponse(7, unicode)]);
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('reports a malformed line and continues with the next line in the same chunk', () => {
    const buffer = new StdioReadBuffer();
    buffer.append(Buffer.from(`not-json\n${responseLine(9, 'after-bad-line')}\n`));
    expect(() => buffer.readMessage()).toThrow();
    expect(buffer.readMessage()).toEqual(expectedResponse(9, 'after-bad-line'));
    expect(buffer.readMessage()).toBeNull();
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('accepts a frame at the exact byte limit and rejects one byte over', () => {
    const limit = 4096;
    const exact = frameWithLineBytes(limit);
    const buffer = new StdioReadBuffer(limit);
    buffer.append(exact.frame);
    expect(buffer.readMessage()).toEqual(expectedResponse(1, exact.text));
    expect(buffer.bufferedBytes).toBe(0);

    const over = frameWithLineBytes(limit + 1);
    buffer.append(over.frame);
    expect(() => buffer.readMessage()).toThrow(
      expect.objectContaining({
        name: 'StdioMessageTooLargeError',
        limitBytes: limit,
        message: 'MCP stdio message exceeds the 4 KiB limit',
      }),
    );
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('rejects an oversized single chunk even when it ends with a newline', () => {
    const buffer = new StdioReadBuffer(1024);
    const oversized = frameWithLineBytes(64 * 1024).frame;
    buffer.append(oversized);
    expect(() => buffer.readMessage()).toThrow(StdioMessageTooLargeError);
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('rejects an unterminated flood as soon as it crosses the limit and recovers', () => {
    const limit = 4096;
    const buffer = new StdioReadBuffer(limit);
    const chunk = Buffer.alloc(64, 'x');
    for (let i = 0; i < limit / chunk.length; i++) {
      buffer.append(chunk);
      expect(buffer.readMessage()).toBeNull();
      expect(buffer.bufferedBytes).toBeLessThanOrEqual(limit);
    }
    buffer.append(chunk);
    expect(() => buffer.readMessage()).toThrow(StdioMessageTooLargeError);
    expect(buffer.bufferedBytes).toBe(0);

    buffer.append(Buffer.from(`${responseLine(2, 'recovered')}\n`));
    expect(buffer.readMessage()).toEqual(expectedResponse(2, 'recovered'));
  });

  it('applies the limit per message rather than to a multi-line chunk', () => {
    const buffer = new StdioReadBuffer(256);
    const lines = Array.from({ length: 10 }, (_, i) => responseLine(i + 1, 'x'.repeat(100)));
    const combined = Buffer.from(`${lines.join('\n')}\n`);
    expect(combined.length).toBeGreaterThan(256);
    buffer.append(combined);
    expect(drain(buffer)).toHaveLength(10);
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('scans each byte at most once and never repeatedly concatenates chunks', () => {
    const chunkBytes = 4096;
    const chunkCount = 256;
    const totalPayloadBytes = chunkBytes * chunkCount;
    const buffer = new StdioReadBuffer(totalPayloadBytes + 1024);
    let scannedBytes = 0;
    const indexOfSpy = vi.spyOn(Buffer.prototype, 'indexOf');
    const concatSpy = vi.spyOn(Buffer, 'concat');
    try {
      const payloadChunk = Buffer.alloc(chunkBytes, 'y');
      for (let i = 0; i < chunkCount; i++) {
        buffer.append(payloadChunk);
        expect(buffer.readMessage()).toBeNull();
      }
      buffer.append(Buffer.from('\n'));
      expect(() => buffer.readMessage()).toThrow();
      for (const [index, call] of indexOfSpy.mock.calls.entries()) {
        if (call[0] === 0x0a) {
          scannedBytes += indexOfSpy.mock.contexts[index]!.length - Number(call[1] ?? 0);
        }
      }
      expect(scannedBytes).toBe(totalPayloadBytes + 1);
      expect(concatSpy).not.toHaveBeenCalled();
    } finally {
      indexOfSpy.mockRestore();
      concatSpy.mockRestore();
    }
  });

  it('compacts a small trailing fragment so it does not retain a large source buffer', () => {
    const buffer = new StdioReadBuffer();
    const firstLine = Buffer.from(`${responseLine(1, 'z'.repeat(128 * 1024))}\n`);
    const fragment = Buffer.from('{"jsonrpc":"2.0"');
    const source = Buffer.concat([firstLine, fragment, Buffer.alloc(128 * 1024, 0)]);
    const used = source.subarray(0, firstLine.length + fragment.length);
    buffer.append(used);
    const message = buffer.readMessage() as unknown as { result: { content: [{ text: string }] } };
    expect(message.result.content[0].text).toHaveLength(128 * 1024);
    expect(buffer.bufferedBytes).toBe(fragment.length);
    const retained = (buffer as unknown as { chunks: Buffer[] }).chunks[0];
    expect(retained?.buffer.byteLength).toBeLessThan(source.buffer.byteLength);
    expect(retained?.buffer).not.toBe(source.buffer);

    buffer.append(Buffer.from(`,"id":2,"result":{}}\n`));
    expect(buffer.readMessage()).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    expect(buffer.bufferedBytes).toBe(0);
  });

  it('parses a multi-MiB frame within the default 32 MiB limit with bounded retention', () => {
    expect(DEFAULT_MAX_STDIO_MESSAGE_BYTES).toBe(32 * 1024 * 1024);
    const buffer = new StdioReadBuffer();
    const payload = 'k'.repeat(8 * 1024 * 1024);
    const frame = Buffer.from(responseLine(42, payload));
    const chunkBytes = 64 * 1024;
    for (let offset = 0; offset < frame.length; offset += chunkBytes) {
      buffer.append(frame.subarray(offset, Math.min(frame.length, offset + chunkBytes)));
      expect(buffer.readMessage()).toBeNull();
      expect(buffer.bufferedBytes).toBeLessThanOrEqual(frame.length);
    }
    buffer.append(Buffer.from('\n'));
    expect(buffer.bufferedBytes).toBeLessThanOrEqual(frame.length + 1);
    const message = buffer.readMessage() as unknown as { id: number; result: { content: [{ text: string }] } };
    expect(message.id).toBe(42);
    expect(message.result.content[0].text).toHaveLength(payload.length);
    expect(message.result.content[0].text).toBe(payload);
    expect(buffer.bufferedBytes).toBe(0);
  });
});
