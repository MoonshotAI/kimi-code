import { once } from 'node:events';
import { startMcpIssuer } from '@moonshot-ai/testkit/fixtures';
import { connect } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  type CallbackServer,
  OAuthCallbackClosedError,
  OAuthCallbackDeniedError,
  startCallbackServer,
} from '#/mcpCore/oauth/callback-server';
import { McpOAuthCancelledError, McpOAuthService } from '#/mcpCore/oauth/service';

import { createMemoryMcpOAuthStore, UNREACHABLE_SERVER_ORIGIN } from '../stubs';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function trackServer(server: CallbackServer): void {
  cleanups.push(() => server.close());
}

async function openUnusedConnection(server: CallbackServer): Promise<void> {
  const socket = connect(Number(new URL(server.redirectUri).port), '127.0.0.1');
  cleanups.push(() => {
    socket.destroy();
  });
  await once(socket, 'connect');
}

async function startRegistrationServer(): Promise<{ readonly url: string }> {
  const server = await startMcpIssuer({ clientId: 'test-client', token: false });
  cleanups.push(server.close);
  return server;
}

describe('startCallbackServer', () => {
  async function deliver(query: string) {
    const server = await startCallbackServer();
    trackServer(server);
    await openUnusedConnection(server);
    const pending = server.waitForCode({ timeoutMs: 10_000 }).catch((error: unknown) => error);

    const response = await fetch(`${server.redirectUri}?${query}`);
    await server.close();

    const html = await response.text();
    return { status: response.status, html, result: await pending };
  }

  it('closes unused connections and delivers the full 200 HTML for a code callback', async () => {
    const { status, html, result } = await deliver('code=code-1&state=state-1');

    expect(status).toBe(200);
    expect(html).toContain('Sign-in complete');
    expect(html.endsWith('</body></html>')).toBe(true);
    expect(result).toEqual({ code: 'code-1', state: 'state-1' });
  }, 2_000);

  it('closes unused connections and delivers the cancelled HTML when access is denied', async () => {
    const { status, html, result } = await deliver('error=access_denied');

    expect(status).toBe(400);
    expect(html).toContain('Sign-in cancelled');
    expect(html.endsWith('</body></html>')).toBe(true);
    expect(result).toBeInstanceOf(OAuthCallbackDeniedError);
    expect((result as Error).message).toBe('OAuth error: access_denied');
  }, 2_000);

  it('closes unused connections and delivers the error HTML for other OAuth errors', async () => {
    const { status, html, result } = await deliver('error=server_error&error_description=boom');

    expect(status).toBe(400);
    expect(html).toContain('Sign-in failed');
    expect(html.endsWith('</body></html>')).toBe(true);
    expect(result).toBeInstanceOf(Error);
    expect(result).not.toBeInstanceOf(OAuthCallbackDeniedError);
    expect((result as Error).message).toBe('OAuth error: server_error — boom');
  }, 2_000);

  it.each(['close', 'abort', 'timeout'] as const)('releases unused connections on %s', async (reason) => {
    const server = await startCallbackServer();
    trackServer(server);
    await openUnusedConnection(server);
    const controller = new AbortController();
    const pending = server.waitForCode({
      signal: controller.signal,
      timeoutMs: reason === 'timeout' ? 10 : 10_000,
    });
    const rejection = expect(pending).rejects.toThrow(
      reason === 'close'
        ? 'OAuth callback listener closed'
        : reason === 'abort'
          ? 'cancelled'
          : 'OAuth callback timed out',
    );

    if (reason === 'abort') controller.abort(new Error('cancelled'));
    if (reason === 'timeout') await rejection;
    await server.close();

    await rejection;
  }, 2_000);

  it('resolves a late waitForCode with a callback that arrived before it', async () => {
    const server = await startCallbackServer();
    trackServer(server);

    const response = await fetch(`${server.redirectUri}?code=early-code&state=early-state`);
    expect(response.status).toBe(200);

    await expect(server.waitForCode({ timeoutMs: 10_000 })).resolves.toEqual({
      code: 'early-code',
      state: 'early-state',
    });
  });

  it('delivers the callback payload to a pending wait', async () => {
    const server = await startCallbackServer();
    trackServer(server);
    const pending = server.waitForCode({ timeoutMs: 10_000 });

    await fetch(`${server.redirectUri}?code=code-1&state=state-1`);

    await expect(pending).resolves.toEqual({ code: 'code-1', state: 'state-1' });
  });

  it('rejects a pending wait with a closed error when explicitly closed', async () => {
    const server = await startCallbackServer();
    trackServer(server);
    const pending = server.waitForCode({ timeoutMs: 10_000 });
    const rejection = expect(pending).rejects.toBeInstanceOf(OAuthCallbackClosedError);

    await server.close();

    await rejection;
  });

  it('rejects a late waitForCode after close', async () => {
    const server = await startCallbackServer();
    trackServer(server);

    await server.close();

    await expect(server.waitForCode({ timeoutMs: 10_000 })).rejects.toBeInstanceOf(
      OAuthCallbackClosedError,
    );
  });
});

describe('McpOAuthService cancellation', () => {
  async function beginFlow(): Promise<{
    readonly service: McpOAuthService;
    readonly flow: Awaited<ReturnType<McpOAuthService['beginAuthorization']>>;
  }> {
    const service = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    cleanups.push(() => service.dispose());
    const registrationServer = await startRegistrationServer();
    const provider = service.getProvider('example', `${UNREACHABLE_SERVER_ORIGIN}/rpc`);
    await provider.ready;
    await provider.saveDiscoveryState({
      authorizationServerUrl: registrationServer.url,
      authorizationServerMetadata: {
        issuer: registrationServer.url,
        authorization_endpoint: `${registrationServer.url}/authorize`,
        token_endpoint: `${registrationServer.url}/token`,
        registration_endpoint: `${registrationServer.url}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        token_endpoint_auth_methods_supported: ['none'],
      },
    });
    const flow = await service.beginAuthorization('example', `${UNREACHABLE_SERVER_ORIGIN}/rpc`);
    return { service, flow };
  }

  it('rejects an in-flight completion with a cancelled reason when its wait is cancelled', async () => {
    const { flow } = await beginFlow();
    const completion = flow.complete({ timeoutMs: 10_000 });
    const rejection = expect(completion).rejects.toMatchObject({
      name: 'McpOAuthCancelledError',
      message: expect.stringContaining('OAuth authorization wait cancelled'),
      details: { reason: 'cancelled' },
    });

    await flow.cancel();

    await rejection;
  }, 15000);

  it('rejects an in-flight completion with a cancelled reason when the browser denies access', async () => {
    const { flow } = await beginFlow();
    const completion = flow.complete({ timeoutMs: 10_000 });
    const rejection = expect(completion).rejects.toBeInstanceOf(McpOAuthCancelledError);
    const redirectUri = flow.authorizationUrl.searchParams.get('redirect_uri')!;
    const state = flow.authorizationUrl.searchParams.get('state');
    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('error', 'access_denied');
    if (state !== null) callbackUrl.searchParams.set('state', state);

    const response = await fetch(callbackUrl);
    await response.text();

    await rejection;
    await expect(completion).rejects.toMatchObject({ details: { reason: 'cancelled' } });
  }, 15000);
});
