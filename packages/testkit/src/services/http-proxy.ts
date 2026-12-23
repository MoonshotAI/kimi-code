import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import { RequestLog } from '#/services/request-log';

export type ProxyEndpoint = 'connect' | 'unknown';

export interface ProxyRequest {
  readonly index: number;
  readonly endpoint: ProxyEndpoint;
  readonly method: string;
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly proxyAuthorization?: string;
}

export interface HttpProxy {
  readonly url: string;
  readonly port: number;
  requests(endpoint?: ProxyEndpoint): readonly ProxyRequest[];
  targets(): readonly string[];
  problems(): readonly string[];
  verify(): void;
  close(): Promise<void>;
}

export async function startHttpProxy(): Promise<HttpProxy> {
  const proxy = new HttpProxyImpl();
  await proxy.listen();
  return proxy;
}

class HttpProxyImpl implements HttpProxy {
  private readonly log = new RequestLog<ProxyEndpoint, ProxyRequest>();
  private readonly sockets = new Set<Duplex>();
  private readonly server = createServer((request, response) => this.refuse(request, response));
  private listeningPort = 0;

  constructor() {
    this.server.on('connection', (socket) => this.track(socket));
    this.server.on('connect', (request: IncomingMessage, client: Duplex, head: Buffer) => this.tunnel(request, client, head));
  }

  get port(): number {
    return this.listeningPort;
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.listeningPort)}`;
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject);
        this.listeningPort = (this.server.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  requests(endpoint?: ProxyEndpoint): readonly ProxyRequest[] {
    return this.log.requests(endpoint);
  }

  targets(): readonly string[] {
    return this.log.requests('connect').map((request) => request.target);
  }

  problems(): readonly string[] {
    return this.log.problems();
  }

  verify(): void {
    this.log.verify('The fake HTTP proxy', []);
  }

  close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private tunnel(request: IncomingMessage, client: Duplex, head: Buffer): void {
    this.track(client);
    const target = request.url ?? '';
    this.record('connect', request, target);
    const port = portOf(target);
    if (port === undefined) {
      this.log.problem(`CONNECT ${target} does not name a port`);
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const upstream = connect(port, '127.0.0.1');
    this.track(upstream);
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on('error', () => {
      if (upstream.connecting) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      else client.destroy();
    });
    client.on('error', () => upstream.destroy());
  }

  private refuse(request: IncomingMessage, response: ServerResponse): void {
    const target = request.url ?? '';
    this.record('unknown', request, target);
    this.log.problem(`the fake HTTP proxy only tunnels with CONNECT, but got ${request.method ?? 'GET'} ${target}`);
    response.writeHead(501, { 'content-type': 'text/plain' });
    response.end('the fake HTTP proxy only tunnels with CONNECT');
  }

  private record(endpoint: ProxyEndpoint, request: IncomingMessage, target: string): void {
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : (value ?? '')]));
    const proxyAuthorization = headers['proxy-authorization'];
    this.log.add({
      index: this.log.size,
      endpoint,
      method: request.method ?? '',
      target,
      headers,
      ...(proxyAuthorization === undefined ? {} : { proxyAuthorization }),
    });
  }

  private track(socket: Duplex | Socket): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
  }
}

function portOf(authority: string): number | undefined {
  const separator = authority.lastIndexOf(':');
  if (separator === -1) return undefined;
  const port = Number(authority.slice(separator + 1));
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}
