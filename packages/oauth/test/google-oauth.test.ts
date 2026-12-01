import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyGoogleGeminiConfig,
  GOOGLE_DEFAULT_CLIENT_ID,
  GOOGLE_DEFAULT_CLIENT_SECRET,
  GOOGLE_GEMINI_DEFAULT_MODELS,
  GOOGLE_GEMINI_PROVIDER_ID,
  GoogleOAuthManager,
  OAuthError,
  OAuthUnauthorizedError,
} from '../src';
import type { GoogleDeviceAuthorization, GoogleLoginResult, ManagedKimiConfigShape } from '../src';
import { setGlobal, restoreGlobals } from './stubs';

/** Start a browser login flow and resolve once the callback server is up. */
async function startFlow(manager: GoogleOAuthManager): Promise<{
  readonly port: number;
  readonly state: string;
  readonly login: Promise<GoogleLoginResult>;
}> {
  let resolveAuth: (data: GoogleDeviceAuthorization) => void = () => {};
  const authReady = new Promise<GoogleDeviceAuthorization>((resolve) => {
    resolveAuth = resolve;
  });
  const login = manager.startLoginFlow({
    onAuthUrl: (data) => {
      resolveAuth(data);
    },
  });
  const { port, state } = await authReady;
  return { port, state, login };
}

/** The token-exchange response the Google token endpoint answers with. */
function tokenExchangeResponse(): { ok: boolean; json: () => Record<string, unknown> } {
  return {
    ok: true,
    json: () => ({
      access_token: 'google-access-token',
      refresh_token: 'google-refresh-token',
      expires_in: 3600,
    }),
  };
}

describe('Google OAuth & Gemini Module', () => {
  let tmpDir: string;
  let manager: GoogleOAuthManager;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'google-oauth-test-'));
    spyOn(GoogleOAuthManager, 'detectAntigravityCredentials').mockReturnValue({
      available: false,
    });
    manager = new GoogleOAuthManager({ credentialsDir: tmpDir });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    mock.restore();
    restoreGlobals();
  });

  it('saves and loads Google OAuth token info', async () => {
    expect(await manager.hasToken()).toBe(false);
    expect(await manager.getValidAccessToken()).toBeUndefined();

    const token = {
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      scope: 'https://www.googleapis.com/auth/generative-language',
      tokenType: 'Bearer',
      expiresIn: 3600,
    };

    await manager.saveToken(token);
    expect(await manager.hasToken()).toBe(true);

    const loaded = await manager.loadToken();
    expect(loaded).toEqual(token);

    const validToken = await manager.getValidAccessToken();
    expect(validToken).toBe('test-access-token');

    await manager.logout();
    expect(await manager.hasToken()).toBe(false);
  });

  it('automatically refreshes token when close to expiration', async () => {
    const expiredToken = {
      accessToken: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60, // expires in 60s (< 300s buffer)
      scope: 'https://www.googleapis.com/auth/generative-language',
      tokenType: 'Bearer',
      expiresIn: 60,
    };
    await manager.saveToken(expiredToken);

    const fetchMock = mock().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'new-refreshed-access-token',
        expires_in: 7200,
        token_type: 'Bearer',
      }),
    });
    setGlobal('fetch', fetchMock);

    const token = await manager.getValidAccessToken();
    expect(token).toBe('new-refreshed-access-token');
    expect(fetchMock).toHaveBeenCalled();

    const loaded = await manager.loadToken();
    expect(loaded?.accessToken).toBe('new-refreshed-access-token');
    expect(loaded?.refreshToken).toBe('valid-refresh-token');

    const [, requestInit] = fetchMock.mock.calls[0]! as [string, RequestInit];
    const rawBody = requestInit.body;
    if (typeof rawBody !== 'string') throw new Error('expected string request body');
    const body = new URLSearchParams(rawBody);
    expect(body.get('client_id')).toBe(GOOGLE_DEFAULT_CLIENT_ID);
    // A missing secret makes Google reject the refresh with 401 invalid_client.
    expect(body.get('client_secret')).toBe(GOOGLE_DEFAULT_CLIENT_SECRET);
    expect((body.get('client_secret') ?? '').length).toBeGreaterThan(0);
  });

  it('applies Google Gemini configuration to ManagedKimiConfigShape', () => {
    const config: ManagedKimiConfigShape = {
      providers: {},
      models: {},
    };

    const result = applyGoogleGeminiConfig(config, {
      authType: 'oauth',
      models: GOOGLE_GEMINI_DEFAULT_MODELS,
      selectedModel: 'gemini-2.5-pro',
      thinking: true,
      effort: 'high',
    });

    expect(result.defaultModel).toBe('google-gemini/gemini-2.5-pro');
    expect(config.providers[GOOGLE_GEMINI_PROVIDER_ID]).toBeDefined();
    expect(config.providers[GOOGLE_GEMINI_PROVIDER_ID]?.type).toBe('google-genai');
    expect(config.models?.[`google-gemini/gemini-2.5-pro`]).toBeDefined();
    expect(config.models?.[`google-gemini/gemini-2.5-flash`]).toBeDefined();
    expect(config.thinking?.enabled).toBe(true);
    expect(config.thinking?.effort).toBe('high');
  });

  it('throws OAuthUnauthorizedError instead of returning a stale token when refresh fails', async () => {
    await manager.saveToken({
      accessToken: 'stale-access-token',
      refreshToken: 'dead-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    spyOn(console, 'warn').mockImplementation(() => {});
    setGlobal(
      'fetch',
      mock().mockResolvedValue({ ok: false, status: 400, text: async () => 'invalid_grant' }),
    );

    await expect(manager.getValidAccessToken()).rejects.toThrow(OAuthUnauthorizedError);
    await expect(manager.getValidAccessToken()).rejects.toThrow(/run \/login/);
  });

  it('coalesces concurrent getValidAccessToken calls into one refresh', async () => {
    await manager.saveToken({
      accessToken: 'near-expiry-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    const fetchMock = mock().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'refreshed-token',
        refresh_token: 'valid-refresh-token',
        expires_in: 7200,
      }),
    });
    setGlobal('fetch', fetchMock);

    const [a, b] = await Promise.all([
      manager.getValidAccessToken(),
      manager.getValidAccessToken(),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toBe('refreshed-token');
    expect(b).toBe('refreshed-token');
  });

  it('does not let a stale Antigravity file destroy a working credential', async () => {
    await manager.saveToken({
      accessToken: 'my-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    // The Antigravity file exists but holds an EXPIRED token, and it has no
    // refresh token of its own. Importing it must not reach storage.
    const credsPath = join(tmpDir, 'oauth_creds.json');
    writeFileSync(
      credsPath,
      JSON.stringify({
        access_token: 'stale-imported-token',
        expiry_date: Date.now() - 60_000,
      }),
    );
    spyOn(GoogleOAuthManager, 'detectAntigravityCredentials').mockReturnValue({
      available: true,
      credsPath,
    });

    spyOn(console, 'warn').mockImplementation(() => {});
    setGlobal(
      'fetch',
      mock().mockResolvedValue({ ok: false, status: 400, text: async () => 'invalid_grant' }),
    );

    await expect(manager.getValidAccessToken()).rejects.toThrow(OAuthUnauthorizedError);

    const stored = await manager.loadToken();
    expect(stored?.refreshToken).toBe('valid-refresh-token');
    expect(stored?.accessToken).toBe('my-access-token');
  });

  it('propagates the failure reason from importAntigravityCredentials', async () => {
    const missingPath = join(tmpDir, 'missing', 'oauth_creds.json');
    spyOn(GoogleOAuthManager, 'detectAntigravityCredentials').mockReturnValue({
      available: true,
      credsPath: missingPath,
    });

    await expect(manager.importAntigravityCredentials()).rejects.toThrow(OAuthError);
    await expect(manager.importAntigravityCredentials()).rejects.toThrow(missingPath);
  });

  it('refuses to construct without a home directory', () => {
    const previous = {
      HOME: process.env['HOME'],
      USERPROFILE: process.env['USERPROFILE'],
      KIMI_CODE_HOME: process.env['KIMI_CODE_HOME'],
    };
    delete process.env['HOME'];
    delete process.env['USERPROFILE'];
    delete process.env['KIMI_CODE_HOME'];
    try {
      expect(() => new GoogleOAuthManager()).toThrow(/home directory/i);
    } finally {
      if (previous.HOME !== undefined) process.env['HOME'] = previous.HOME;
      if (previous.USERPROFILE !== undefined) process.env['USERPROFILE'] = previous.USERPROFILE;
      if (previous.KIMI_CODE_HOME !== undefined) {
        process.env['KIMI_CODE_HOME'] = previous.KIMI_CODE_HOME;
      }
    }
  });

  it('rejects a refresh response that carries no access_token instead of storing an empty one', async () => {
    await manager.saveToken({
      accessToken: 'my-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    spyOn(console, 'warn').mockImplementation(() => {});
    setGlobal(
      'fetch',
      mock().mockResolvedValue({ ok: true, json: () => ({ expires_in: 3600 }) }),
    );

    const failure = await manager.getValidAccessToken().then(
      () => null,
      (error: unknown) => error,
    );

    // The working credential must survive: persisting the empty token would
    // log the user out with no error (`hasToken()` would turn false).
    expect(String(failure)).toMatch(/access_token/);
    const stored = await manager.loadToken();
    expect(stored?.accessToken).toBe('my-access-token');
    expect(await manager.hasToken()).toBe(true);
  });

  it('rejects a refresh response whose expires_in is not a positive number', async () => {
    await manager.saveToken({
      accessToken: 'my-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    spyOn(console, 'warn').mockImplementation(() => {});
    setGlobal(
      'fetch',
      mock().mockResolvedValue({
        ok: true,
        json: () => ({ access_token: 'new-token', expires_in: 'soon' }),
      }),
    );

    const failure = await manager.getValidAccessToken().then(
      () => null,
      (error: unknown) => error,
    );

    // A NaN `expiresAt` would have made every later refresh check skip
    // (`expiresAt > 0` is false for NaN), serving an expired token forever.
    expect(String(failure)).toMatch(/expires_in/);
    const stored = await manager.loadToken();
    expect(stored?.accessToken).toBe('my-access-token');
    expect(Number.isNaN(stored?.expiresAt)).toBe(false);
  });

  it('measures the Antigravity fallback margin against the clock after the failed refresh', async () => {
    const realNow = Date.now();
    let clock = realNow;
    spyOn(Date, 'now').mockImplementation(() => clock);

    await manager.saveToken({
      accessToken: 'my-access-token',
      refreshToken: 'valid-refresh-token',
      expiresAt: Math.floor(realNow / 1000) + 60,
      scope: '',
      tokenType: 'Bearer',
      expiresIn: 60,
    });

    // The imported file has 400s left at the START of the refresh, so it
    // clears the 5-minute margin against the pre-refresh clock — but the
    // failed refresh below burns 300s, leaving it 100s from expiry.
    const credsPath = join(tmpDir, 'oauth_creds.json');
    writeFileSync(
      credsPath,
      JSON.stringify({ access_token: 'imported-token', expiry_date: realNow + 400_000 }),
    );
    spyOn(GoogleOAuthManager, 'detectAntigravityCredentials').mockReturnValue({
      available: true,
      credsPath,
    });

    spyOn(console, 'warn').mockImplementation(() => {});
    setGlobal(
      'fetch',
      mock().mockImplementation(() => {
        clock = realNow + 300_000;
        return { ok: false, status: 400, text: () => 'invalid_grant' };
      }),
    );

    const failure = await manager.getValidAccessToken().then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(OAuthUnauthorizedError);
    const stored = await manager.loadToken();
    expect(stored?.accessToken).toBe('my-access-token');
  });

  it('keeps the login flow alive when a callback arrives with the wrong state', async () => {
    const realFetch = globalThis.fetch;
    setGlobal('fetch', mock().mockResolvedValue(tokenExchangeResponse()));

    const { port, state, login } = await startFlow(manager);

    // Anything that can reach the loopback port — a stray tab, a link scanner,
    // a page probing local ports — must not be able to cancel the login.
    const wrong = await realFetch(`http://127.0.0.1:${port}/oauth2callback?state=not-the-state`);
    expect(wrong.status).toBe(400);
    await wrong.text();

    const right = await realFetch(
      `http://127.0.0.1:${port}/oauth2callback?state=${state}&code=good-code`,
    );
    expect(right.status).toBe(200);
    await right.text();

    const result = await login;
    expect(result.token.accessToken).toBe('google-access-token');
    expect(result.providerName).toBe(GOOGLE_GEMINI_PROVIDER_ID);
  });

  it('keeps the login flow alive when an unauthenticated callback carries an error', async () => {
    const realFetch = globalThis.fetch;
    setGlobal('fetch', mock().mockResolvedValue(tokenExchangeResponse()));

    const { port, state, login } = await startFlow(manager);

    // `error` is only authoritative on a callback carrying the state this
    // instance generated; without it the request is unauthenticated.
    const forged = await realFetch(
      `http://127.0.0.1:${port}/oauth2callback?state=not-the-state&error=access_denied`,
    );
    expect(forged.status).toBe(400);
    await forged.text();

    const right = await realFetch(
      `http://127.0.0.1:${port}/oauth2callback?state=${state}&code=good-code`,
    );
    expect(right.status).toBe(200);
    await right.text();

    const result = await login;
    expect(result.token.accessToken).toBe('google-access-token');
  });

  it('still rejects the flow when the matching state carries an error', async () => {
    const { port, state, login } = await startFlow(manager);
    const outcome = login.then(
      () => null,
      (error: unknown) => error,
    );

    // The user denied consent in the browser: Google's error redirect echoes
    // the state (RFC 6749 §4.1.2.1), and that must still end the flow.
    const denied = await fetch(
      `http://127.0.0.1:${port}/oauth2callback?state=${state}&error=access_denied`,
    );
    expect(denied.status).toBe(400);
    await denied.text();

    expect(String(await outcome)).toMatch(/access_denied/);
  });

  it('keeps the login flow alive when handling an unauthenticated request throws', async () => {
    const realFetch = globalThis.fetch;
    setGlobal('fetch', mock().mockResolvedValue(tokenExchangeResponse()));

    const { port, state, login } = await startFlow(manager);

    // `new URL('http://[', base)` throws, so this request fails before the
    // state check: the catch-all must answer it without ending the flow.
    const sock = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => {
        sock.write('GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        resolve();
      });
      sock.once('error', reject);
    });
    // Let the server run the handler (and throw) before moving on.
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    sock.destroy();

    const right = await realFetch(
      `http://127.0.0.1:${port}/oauth2callback?state=${state}&code=good-code`,
    );
    expect(right.status).toBe(200);
    await right.text();

    const result = await login;
    expect(result.token.accessToken).toBe('google-access-token');
  });

  it('rejects an already-aborted login without leaving a callback server listening', async () => {
    const controller = new AbortController();
    controller.abort();

    const failure = await manager.startLoginFlow({ signal: controller.signal }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(failure)).toMatch(/aborted/i);
  });
});
