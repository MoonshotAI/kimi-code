import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { KapClient } from '@moonshot-ai/testkit/kap';

export async function loseReply<T>(
  server: KapClient,
  send: (client: KapClient) => Promise<T>,
  beforeLoss: (receipt: T) => Promise<void>,
): Promise<T> {
  const observed = deferred<T>();
  let forwarded = 0;
  const forward = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (++forwarded !== 1 || !request.url?.startsWith('/api/v1/') || !['PUT', 'POST'].includes(request.method ?? '')) {
        throw new Error('Expected one local KAP submission.');
      }
      if (request.headers.authorization !== `Bearer ${server.token}`) throw new Error('Missing KAP client credentials.');
      const upstream = await fetch(server.origin + request.url, {
        method: request.method!,
        headers: {
          authorization: request.headers.authorization,
          'content-type': request.headers['content-type'] ?? 'application/json',
        },
        body: await buffer(request),
      });
      const envelope = await upstream.json() as { code: number; data: T };
      if (!upstream.ok || envelope.code !== 0) throw new Error(`Upstream rejected the write: ${upstream.status} / ${envelope.code}`);
      await beforeLoss(envelope.data);
      if (response.headersSent || response.destroyed) throw new Error('The downstream connection changed before the controlled loss.');
      observed.resolve(envelope.data);
    } catch (error) {
      observed.reject(error instanceof Error ? error : new Error(String(error)));
    } finally {
      response.destroy();
    }
  };
  const relay = createServer((request, response) => { void forward(request, response); });
  relay.listen(0, '127.0.0.1');
  try {
    await once(relay, 'listening');
    const address = relay.address();
    if (!address || typeof address === 'string') throw new Error('No TCP address for the reply relay.');
    const client = new KapClient({ origin: () => `http://127.0.0.1:${address.port}`, token: () => server.token });
    const downstream = send(client).then(
      () => { throw new Error('The caller unexpectedly received a response.'); },
      (error: unknown) => {
        if (!observed.settled || !(error instanceof TypeError) || !['UND_ERR_SOCKET', 'ECONNRESET'].includes((error.cause as NodeJS.ErrnoException | undefined)?.code ?? '')) {
          throw error;
        }
      },
    );
    const [receipt] = await Promise.all([observed.promise, downstream]);
    if (forwarded !== 1) throw new Error('The caller repeated the request during the controlled loss.');
    return receipt;
  } finally {
    relay.closeAllConnections();
    await new Promise<void>(resolve => relay.close(() => resolve()));
  }
}
