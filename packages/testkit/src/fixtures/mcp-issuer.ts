import { startFakeMcpHttpServer, type FakeMcpHttpResponse } from '#/fixtures/mcp-http';
import { deferred } from '#/fixtures/wait';

export interface McpIssuerOptions {
  readonly clientId?: string;
  readonly registration?: boolean;
  readonly token?: false | { readonly accessToken: string; readonly refreshToken?: string };
  readonly expiresIn?: number;
  readonly refresh?: false | 'invalid_grant' | 'unavailable';
  readonly challenge?: boolean;
  readonly hold?: 'exchange' | 'all';
}

export async function startMcpIssuer(options: McpIssuerOptions = {}) {
  const counts = { requests: 0, register: 0, token: 0, exchange: 0, refresh: 0 };
  const registerScopes: Array<string | undefined> = [];
  const exchange = deferred();
  const release = deferred();
  const server = await startFakeMcpHttpServer({
    tools: [],
    async intercept(request): Promise<FakeMcpHttpResponse> {
      counts.requests++;
      if (options.hold === 'all') await release.promise;
      if (options.registration !== false && request.method === 'POST' && request.url === '/register') {
        const metadata = JSON.parse(request.body) as Record<string, unknown>;
        counts.register++;
        registerScopes.push(typeof metadata['scope'] === 'string' ? metadata['scope'] : undefined);
        return { status: 201, json: { ...metadata, client_id: options.clientId ?? `test-client-${counts.register}` } };
      }
      if (options.token !== false && request.method === 'POST' && request.url === '/token') {
        counts.token++;
        const grant = new URLSearchParams(request.body).get('grant_type');
        if (grant === 'authorization_code') {
          counts.exchange++;
          exchange.resolve();
          if (options.hold === 'exchange') await release.promise;
        } else if (grant === 'refresh_token' && options.refresh !== false) {
          counts.refresh++;
          if (options.refresh === 'invalid_grant') return { status: 400, json: { error: 'invalid_grant' } };
          if (options.refresh === 'unavailable') return { status: 500, text: 'broken' };
        } else {
          return { status: 400, json: { error: 'unsupported_grant_type' } };
        }
        return {
          status: 200,
          json: {
            access_token: options.token?.accessToken ?? 'fresh-token',
            refresh_token: options.token?.refreshToken,
            token_type: 'Bearer',
            expires_in: options.expiresIn ?? 3600,
          },
        };
      }
      if (options.challenge) {
        return { status: 401, headers: { 'www-authenticate': 'Bearer realm="mcp"' }, json: { error: 'unauthorized' } };
      }
      return { status: 404 };
    },
  });
  return {
    url: server.origin,
    counts,
    registerScopes,
    exchangeStarted: exchange.promise,
    releaseExchange: () => release.resolve(),
    async close() {
      release.resolve();
      await server.close();
    },
  };
}
