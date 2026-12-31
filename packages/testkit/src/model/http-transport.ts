import { createServer, validateHeaderName, validateHeaderValue, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { TestkitError } from '#/errors';
import type { PlaybackSink } from '#/model/playback';
import { CRASH_STATUS, crashBody, type RequestHandler } from '#/model/transport';

export interface HttpEndpoint {
  readonly origin: string;
  /** Drops every connection and refuses new ones until `online()`. */
  offline(): Promise<void>;
  /** Answers again at the same address. */
  online(): Promise<void>;
  close(): Promise<void>;
}

export async function serveHttp(handler: RequestHandler): Promise<HttpEndpoint> {
  return startHttpFixture((request, response) => {
    void dispatch(handler, request, response);
  });
}

export async function startHttpFixture(listener: RequestListener): Promise<HttpEndpoint> {
  const server = createServer(listener);
  const listen = (port: number): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  const stop = (): Promise<void> =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  await listen(0);
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, offline: stop, online: () => listen(port), close: stop };
}

async function dispatch(handler: RequestHandler, request: IncomingMessage, response: ServerResponse): Promise<void> {
  let bytes: Buffer;
  try {
    bytes = await readBody(request);
  } catch {
    response.destroy();
    return;
  }
  const sink = new HttpSink(request, response);
  try {
    await handler({ method: request.method ?? 'GET', path: request.url ?? '/', headers: headersOf(request), body: bytes.toString('utf8'), bytes: new Uint8Array(bytes) }, sink);
  } catch (error) {
    sink.crash(error);
  }
}

export function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

export function headersOf(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

class HttpSink implements PlaybackSink {
  private readonly goneController = new AbortController();

  constructor(
    private readonly request: IncomingMessage,
    private readonly response: ServerResponse,
  ) {
    response.on('close', () => {
      if (!response.writableFinished) this.goneController.abort();
    });
  }

  get headSent(): boolean {
    return this.response.headersSent;
  }

  get gone(): boolean {
    return this.goneController.signal.aborted || this.response.destroyed;
  }

  get goneSignal(): AbortSignal {
    return this.goneController.signal;
  }

  head(status: number, headers: Readonly<Record<string, string>>): void {
    if (this.response.headersSent || this.gone) return;
    if (!Number.isInteger(status) || status < 100 || status > 999) throw new TestkitError(`HTTP status ${status} is out of range`);
    for (const [name, value] of Object.entries(headers)) {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    }
    this.response.writeHead(status, headers);
    this.response.flushHeaders();
  }

  write(data: string | Uint8Array): void {
    if (this.gone || this.response.writableEnded) return;
    this.response.write(data);
  }

  end(): void {
    if (this.gone || this.response.writableEnded) return;
    this.response.end();
  }

  disconnect(): void {
    this.response.destroy();
  }

  resetConnection(): void {
    this.request.socket.destroy();
  }

  crash(error: unknown): void {
    if (this.gone || this.response.writableEnded) return;
    if (this.response.headersSent) {
      this.response.destroy(error instanceof Error ? error : undefined);
      return;
    }
    this.response.writeHead(CRASH_STATUS, { 'content-type': 'application/json' });
    this.response.end(crashBody(error));
  }
}
