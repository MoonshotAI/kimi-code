/**
 * IPC wire framing — newline-delimited JSON over a `node:net` stream. One
 * socket multiplexes RPC `call`s, RPC `stream`s, and event `listen`s:
 * `hello`/`call`/`stream`/`stream_cancel`/`listen`/`unlisten` go out,
 * `ready`/`result`/`error`/`listen_result`/`event`/`stream_data`/
 * `stream_end`/`stream_error` come back.
 */

/** One NDJSON message. `type` discriminates; other fields depend on it. */
export interface IpcFrame {
  readonly type: string;
  readonly id?: string;
  readonly scope?: string;
  readonly service?: string;
  readonly method?: string;
  readonly arg?: unknown;
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly event?: string;
  readonly token?: string;
  readonly code?: number;
  readonly msg?: string;
  readonly data?: unknown;
}

export function encodeFrame(frame: IpcFrame): string {
  return `${JSON.stringify(frame)}\n`;
}

/**
 * Default cap on the byte length of a single NDJSON frame. A frame that never
 * terminates (a peer that stops sending newlines, a corrupt stream) would
 * otherwise grow the decoder's pending buffer without bound; both sides close
 * the connection once a pending frame crosses this line.
 */
export const DEFAULT_MAX_FRAME_BYTES = 256 * 1024 * 1024;

/** Thrown by `NdjsonDecoder.push` when a pending frame exceeds the cap. */
export class IpcFrameTooLargeError extends Error {
  readonly frameBytes: number;
  readonly maxFrameBytes: number;

  constructor(frameBytes: number, maxFrameBytes: number) {
    super(`ipc frame of ${frameBytes} bytes exceeds the ${maxFrameBytes} byte limit`);
    this.name = 'IpcFrameTooLargeError';
    this.frameBytes = frameBytes;
    this.maxFrameBytes = maxFrameBytes;
  }
}

/**
 * Incremental NDJSON decoder; malformed lines are dropped. Buffering is
 * byte-wise: a socket read boundary can cut a multi-byte UTF-8 character in
 * half, so chunks are concatenated as bytes and only whole lines — which can
 * never end mid-character, since the delimiter is ASCII — are decoded.
 *
 * Chunks are kept in an array with a running byte count and only merged when
 * the incoming chunk actually completes a line, so a large frame that arrives
 * across many socket reads costs one merge instead of one per read.
 */
export class NdjsonDecoder {
  private chunks: Buffer[] = [];
  private pendingBytes = 0;
  private readonly decoder = new TextDecoder('utf-8');
  private readonly maxFrameBytes: number;

  constructor(options: { readonly maxFrameBytes?: number } = {}) {
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  }

  push(chunk: Uint8Array): IpcFrame[] {
    const incoming = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const frames: IpcFrame[] = [];
    this.chunks.push(incoming);
    this.pendingBytes += incoming.length;

    // Nothing to drain until a delimiter shows up: keep the chunks as they are.
    if (incoming.indexOf(0x0a) !== -1) {
      const buffer =
        this.chunks.length === 1 ? (this.chunks[0] as Buffer) : Buffer.concat(this.chunks, this.pendingBytes);
      let start = 0;
      for (;;) {
        const newline = buffer.indexOf(0x0a, start);
        if (newline === -1) break;
        // A trailing half-character can never appear here: 0x0a is a whole
        // character, so the bytes before it are a complete UTF-8 sequence.
        const line = this.decoder.decode(buffer.subarray(start, newline));
        start = newline + 1;
        if (line.length === 0) continue;
        try {
          frames.push(JSON.parse(line) as IpcFrame);
        } catch {
          // drop malformed frames
        }
      }
      // Keep the incomplete tail (bytes, not text) for the next push.
      const tail = buffer.subarray(start) as Buffer;
      this.chunks = tail.length === 0 ? [] : [tail];
      this.pendingBytes = tail.length;
    }

    if (this.pendingBytes > this.maxFrameBytes) {
      throw new IpcFrameTooLargeError(this.pendingBytes, this.maxFrameBytes);
    }
    return frames;
  }
}
