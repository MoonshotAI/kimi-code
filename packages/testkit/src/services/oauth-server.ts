import { TestkitError } from '#/errors';
import { serveHttp } from '#/model/http-transport';
import type { IncomingRequest } from '#/model/transport';

export interface OAuthWireReply {
  readonly status: number;
  readonly body: string | Record<string, unknown>;
  readonly drop?: boolean;
}

export async function startOAuthServer() {
  const replies = new Map<string, OAuthWireReply[]>();
  const recorded: IncomingRequest[] = [];
  const unexpected: string[] = [];
  const server = await serveHttp(async (request, sink) => {
    recorded.push(request);
    const key = `${request.method} ${request.path}`;
    const reply = replies.get(key)?.shift();
    if (reply?.drop) return sink.resetConnection();
    if (!reply) unexpected.push(key);
    sink.head(reply?.status ?? 404, { 'content-type': 'application/json' });
    sink.write(typeof reply?.body === 'string' ? reply.body : JSON.stringify(reply?.body ?? { error: 'no fake response queued', key }));
    sink.end();
  });
  return {
    host: server.origin,
    recorded,
    enqueue(path: string, reply: OAuthWireReply) {
      const key = `POST ${path}`;
      const queue = replies.get(key) ?? [];
      queue.push(reply);
      replies.set(key, queue);
    },
    async close() {
      await server.close();
      if (unexpected.length) throw new TestkitError(`Unscripted OAuth requests: ${unexpected.join(', ')}`);
    },
  };
}
