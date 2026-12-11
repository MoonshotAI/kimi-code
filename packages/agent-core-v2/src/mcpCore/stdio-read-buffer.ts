import { constants as bufferConstants } from 'node:buffer';

import { deserializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export const DEFAULT_MAX_STDIO_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MAX_STDIO_MESSAGE_BYTES = bufferConstants.MAX_STRING_LENGTH;

const LF = 0x0a;
const COMPACT_MIN_SOURCE_BYTES = 64 * 1024;

export class StdioMessageTooLargeError extends Error {
  readonly limitBytes: number;

  constructor(limitBytes: number) {
    super(`MCP stdio message exceeds the ${formatByteLimit(limitBytes)} limit`);
    this.name = 'StdioMessageTooLargeError';
    this.limitBytes = limitBytes;
  }
}

export class StdioReadBuffer {
  private readonly maxMessageBytes: number;
  private readonly lineChunks: Buffer[] = [];
  private readonly chunks: Buffer[] = [];
  private scanOffset = 0;
  private lineBytes = 0;
  private retainedBytes = 0;

  constructor(maxMessageBytes: number = DEFAULT_MAX_STDIO_MESSAGE_BYTES) {
    if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1 || maxMessageBytes > MAX_STDIO_MESSAGE_BYTES) {
      throw new RangeError(`maxMessageBytes must be an integer from 1 to ${MAX_STDIO_MESSAGE_BYTES}, got ${String(maxMessageBytes)}`);
    }
    this.maxMessageBytes = maxMessageBytes;
  }

  get bufferedBytes(): number {
    return this.retainedBytes;
  }

  append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.retainedBytes += chunk.length;
  }

  readMessage(): JSONRPCMessage | null {
    while (this.chunks.length > 0) {
      const head = this.chunks[0]!;
      const newline = head.indexOf(LF, this.scanOffset);
      if (newline === -1) {
        this.lineBytes += head.length - this.scanOffset;
        this.scanOffset = head.length;
        if (this.lineBytes > this.maxMessageBytes) {
          const limitBytes = this.maxMessageBytes;
          this.clear();
          throw new StdioMessageTooLargeError(limitBytes);
        }
        if (this.chunks.length === 1) return null;
        this.chunks.shift();
        this.lineChunks.push(head);
        this.scanOffset = 0;
        continue;
      }
      const lineLength = this.lineBytes + (newline - this.scanOffset);
      if (lineLength > this.maxMessageBytes) {
        const limitBytes = this.maxMessageBytes;
        this.clear();
        throw new StdioMessageTooLargeError(limitBytes);
      }
      const line = this.takeLine(head, newline, lineLength);
      this.consumeHead(head, newline + 1);
      const text = line.toString('utf8');
      return deserializeMessage(text.endsWith('\r') ? text.slice(0, -1) : text);
    }
    return null;
  }

  clear(): void {
    this.lineChunks.length = 0;
    this.chunks.length = 0;
    this.scanOffset = 0;
    this.lineBytes = 0;
    this.retainedBytes = 0;
  }

  private takeLine(head: Buffer, newline: number, lineLength: number): Buffer {
    if (this.lineChunks.length === 0 && this.scanOffset === 0) {
      return head.subarray(0, newline);
    }
    const line = Buffer.allocUnsafe(lineLength);
    let offset = 0;
    for (const part of this.lineChunks) {
      part.copy(line, offset);
      offset += part.length;
    }
    if (this.scanOffset > 0) {
      head.copy(line, offset, 0, this.scanOffset);
      offset += this.scanOffset;
    }
    head.copy(line, offset, this.scanOffset, newline);
    return line;
  }

  private consumeHead(head: Buffer, nextStart: number): void {
    this.retainedBytes -= this.lineBytes + nextStart - this.scanOffset;
    this.lineChunks.length = 0;
    this.lineBytes = 0;
    this.scanOffset = 0;
    const restLength = head.length - nextStart;
    if (restLength === 0) {
      this.chunks.shift();
      return;
    }
    const rest = head.subarray(nextStart);
    this.chunks[0] =
      head.length >= COMPACT_MIN_SOURCE_BYTES && restLength * 2 <= head.length
        ? Buffer.from(rest)
        : rest;
  }
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} bytes`;
}
