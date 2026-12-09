import { describe, expect, it } from 'bun:test';
import { type JsonWebKey } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyGoogleAIPlanConfig,
  createDpopKey,
  dpopProof,
  FileGoogleAIPlanCredentialStorage,
  GOOGLE_AI_PLAN_API_BASE_URL,
  GOOGLE_AI_PLAN_INTERACTIONS_PATH,
  GOOGLE_AI_PLAN_QUOTA_SCOPE,
  GOOGLE_AI_PLAN_TOKEN_ENDPOINT,
  GoogleAIPlanApiError,
  GoogleAIPlanInteractionsClient,
  GoogleAIPlanOAuthManager,
  KimiOAuthToolkit,
} from '../src';
import type {
  FetchLike,
  GoogleAIPlanCredential,
  GoogleAIPlanCredentialStorage,
  ManagedKimiConfigShape,
} from '../src';

function jsonResponse(value: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

function idToken(nonce: string, clientId: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: clientId,
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub: 'subject-1',
      email,
      nonce,
    }),
  ).toString('base64url');
  return `${header}.${payload}.signature`;
}

function param(url: URL, key: string): string {
  return url.searchParams.get(key) ?? '';
}

function inputUrlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function bodyTextOf(init?: RequestInit): string {
  return typeof init?.body === 'string' ? init.body : '';
}

function tokenFetch(tokenBodies: string[], responses: Response[]): FetchLike {
  return (input, init) => {
    expect(inputUrlOf(input)).toBe(GOOGLE_AI_PLAN_TOKEN_ENDPOINT);
    tokenBodies.push(bodyTextOf(init));
    const response = responses.shift();
    if (response === undefined) throw new Error('unexpected token request');
    return Promise.resolve(response);
  };
}

function captureFetch(requests: Request[], body: string): FetchLike {
  return (input, init) => {
    requests.push(new Request(inputUrlOf(input), init));
    return Promise.resolve(
      new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
  };
}

function fakeOAuth(token = 'access-token'): GoogleAIPlanOAuthManager {
  return {
    getValidAccessToken: () => Promise.resolve(token),
  } as unknown as GoogleAIPlanOAuthManager;
}

class MemoryStorage implements GoogleAIPlanCredentialStorage {
  credential: GoogleAIPlanCredential | undefined;

  load(): Promise<GoogleAIPlanCredential | undefined> {
    return Promise.resolve(this.credential);
  }

  save(credential: GoogleAIPlanCredential): Promise<void> {
    this.credential = credential;
    return Promise.resolve();
  }

  remove(): Promise<void> {
    this.credential = undefined;
    return Promise.resolve();
  }
}

function partAt(parts: readonly string[], index: number): string {
  const value = parts[index];
  if (value === undefined) throw new Error(`missing proof part ${String(index)}`);
  return value;
}

describe('google-ai-plan DPoP', () => {
  it('creates a verifiable ES256 proof with the expected claims', async () => {
    const key = await createDpopKey();
    const proof = await dpopProof(key, 'https://oauth2.googleapis.com/token', {
      jti: 'jti-1',
      nonce: 'nonce-1',
    });
    const parts = proof.split('.');
    const headerPart = partAt(parts, 0);
    const payloadPart = partAt(parts, 1);
    const signaturePart = partAt(parts, 2);
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString()) as {
      alg: string;
      typ: string;
      jwk: JsonWebKey;
    };
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(header).toMatchObject({ alg: 'ES256', typ: 'dpop+jwt' });
    expect(payload).toMatchObject({
      htm: 'POST',
      htu: 'https://oauth2.googleapis.com/token',
      jti: 'jti-1',
      nonce: 'nonce-1',
    });
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      header.jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      Buffer.from(signaturePart, 'base64url'),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
    expect(valid).toBe(true);
  });
});

describe('GoogleAIPlanOAuthManager', () => {
  it('signs in with the official client and refreshes once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'google-ai-plan-'));
    try {
      const storage = new FileGoogleAIPlanCredentialStorage(join(dir, 'credential.json'));
      const tokenBodies: string[] = [];
      const tokenResponses: Response[] = [];
      const fetchImpl = tokenFetch(tokenBodies, tokenResponses);
      const manager = new GoogleAIPlanOAuthManager({
        storage,
        fetchImpl,
        clientId: 'test-google-ai-plan-client-id',
        clientSecret: 'test-google-ai-plan-client-secret',
      });
      let resolveAuthUrl: (url: string) => void = () => {};
      const authUrlReady = new Promise<string>((resolve) => {
        resolveAuthUrl = resolve;
      });
      const login = manager.startLoginFlow({
        onAuthUrl: (url) => {
          const parsed = new URL(url);
          const clientId = param(parsed, 'client_id');
          const nonce = param(parsed, 'nonce');
          tokenResponses.push(
            jsonResponse({
              access_token: 'access-1',
              refresh_token: 'refresh-1',
              expires_in: 3599,
              scope: `openid ${GOOGLE_AI_PLAN_QUOTA_SCOPE}`,
              token_type: 'Bearer',
              id_token: idToken(nonce, clientId, 'dev@example.com'),
            }),
            jsonResponse({
              access_token: 'access-2',
              expires_in: 3599,
              scope: GOOGLE_AI_PLAN_QUOTA_SCOPE,
              token_type: 'Bearer',
            }),
          );
          resolveAuthUrl(url);
        },
      });
      const authUrl = new URL(await authUrlReady);
      expect(authUrl.origin).toBe('https://accounts.google.com');
      expect(param(authUrl, 'client_id')).toBe('test-google-ai-plan-client-id');
      expect(param(authUrl, 'scope')).toBe(
        `openid email profile ${GOOGLE_AI_PLAN_QUOTA_SCOPE}`,
      );
      expect(param(authUrl, 'code_challenge_method')).toBe('S256');
      expect(param(authUrl, 'prompt')).toBe('consent');
      const callback = new URL(param(authUrl, 'redirect_uri'));
      callback.searchParams.set('state', param(authUrl, 'state'));
      callback.searchParams.set('code', 'auth-code');
      const callbackResponse = await fetch(callback, { headers: { Connection: 'close' } });
      expect(callbackResponse.status).toBe(200);
      const result = await login;
      expect(result.email).toBe('dev@example.com');
      const saved = await storage.load();
      expect(saved?.accessToken).toBe('access-2');
      expect(saved?.refreshToken).toBe('refresh-1');
      expect(saved?.scope).toContain(GOOGLE_AI_PLAN_QUOTA_SCOPE);
      expect(typeof saved?.dpopPrivateJwk['d']).toBe('string');
      expect(tokenBodies).toHaveLength(2);
      expect(tokenBodies[0]).toContain('grant_type=authorization_code');
      expect(tokenBodies[1]).toContain('grant_type=refresh_token');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refreshes a stored credential before it expires', async () => {
    const storage = new MemoryStorage();
    const key = await createDpopKey();
    storage.credential = {
      accessToken: 'old-access',
      refreshToken: 'refresh-1',
      expiresAt: Math.floor(Date.now() / 1000) + 10,
      scope: GOOGLE_AI_PLAN_QUOTA_SCOPE,
      tokenType: 'Bearer',
      dpopPrivateJwk: key.privateJwk,
    };
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        jsonResponse({
          access_token: 'new-access',
          expires_in: 3599,
          scope: GOOGLE_AI_PLAN_QUOTA_SCOPE,
        }),
      );
    const manager = new GoogleAIPlanOAuthManager({
      storage,
      fetchImpl,
      clientId: 'test-google-ai-plan-client-id',
      clientSecret: 'test-google-ai-plan-client-secret',
    });
    expect(await manager.getValidAccessToken()).toBe('new-access');
    expect(storage.credential?.accessToken).toBe('new-access');
    expect(storage.credential?.refreshToken).toBe('refresh-1');
  });

  it('throws a clear error when no Google AI Plan clientId is configured', async () => {
    const storage = new MemoryStorage();
    const manager = new GoogleAIPlanOAuthManager({ storage, clientId: '', clientSecret: '' });
    let captured: unknown;
    try {
      await manager.startLoginFlow();
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toContain('GOOGLE_AI_PLAN_CLIENT_ID');
  });
});

describe('GoogleAIPlanInteractionsClient', () => {
  it('streams Interactions events with a bearer token', async () => {
    const requests: Request[] = [];
    const sse = [
      'data: {"event_type":"interaction.created","interaction":{"id":"i1"}}',
      '',
      'data: {"event_type":"step.start","index":0,"step":{"type":"model_output"}}',
      '',
      'data: {"event_type":"step.delta","index":0,"delta":{"type":"text","text":"OK"}}',
      '',
      'data: {"event_type":"step.stop","index":0}',
      '',
      'data: {"event_type":"interaction.completed","interaction":{"id":"i1","status":"completed"}}',
      '',
    ].join('\n');
    const client = new GoogleAIPlanInteractionsClient({
      oauth: fakeOAuth(),
      fetchImpl: captureFetch(requests, sse),
    });
    const events: Record<string, unknown>[] = [];
    for await (const event of client.stream({
      model: 'gemini-4-hydrogen',
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'say OK' }] }],
      generationConfig: { thinkingLevel: 'high' },
    })) {
      events.push(event);
    }
    expect(events).toHaveLength(5);
    expect(events[2]).toMatchObject({
      event_type: 'step.delta',
      delta: { type: 'text', text: 'OK' },
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.url).toBe(
      `${GOOGLE_AI_PLAN_API_BASE_URL}${GOOGLE_AI_PLAN_INTERACTIONS_PATH}`,
    );
    expect(request?.headers.get('authorization')).toBe('Bearer access-token');
    const body = (await request?.json()) as Record<string, unknown>;
    expect(body['model']).toBe('gemini-4-hydrogen');
    expect(body['generation_config']).toMatchObject({ thinking_level: 'high' });
  });

  it('maps a non-2xx response to GoogleAIPlanApiError', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(new Response('quota', { status: 402 }));
    const client = new GoogleAIPlanInteractionsClient({ oauth: fakeOAuth(), fetchImpl });
    let caught: unknown;
    try {
      await client.stream({ model: 'gemini-4-hydrogen', input: [] }).next();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GoogleAIPlanApiError);
    expect((caught as GoogleAIPlanApiError).status).toBe(402);
  });
});

describe('applyGoogleAIPlanConfig', () => {
  it('applies the provider and the three plan models', () => {
    const config: ManagedKimiConfigShape = { providers: {}, models: {} };
    const result = applyGoogleAIPlanConfig(config, {
      selectedModel: 'gemini-4-neon',
      thinking: true,
      effort: 'xhigh',
    });
    expect(config.providers['google-ai-plan']).toMatchObject({
      type: 'google-ai-plan',
      oauth: { storage: 'file', key: 'google-ai-plan' },
    });
    expect(config.models?.['google-ai-plan/gemini-4-hydrogen']).toMatchObject({
      provider: 'google-ai-plan',
      model: 'gemini-4-hydrogen',
      supportEfforts: ['low', 'medium', 'high', 'xhigh'],
    });
    expect(config.models?.['google-ai-plan/gemini-4-neon']).toBeDefined();
    expect(config.models?.['google-ai-plan/gemini-4-carbon']).toMatchObject({
      supportEfforts: ['low', 'medium', 'high'],
    });
    expect(result.defaultModel).toBe('google-ai-plan/gemini-4-neon');
    expect(config.thinking).toMatchObject({ enabled: true, effort: 'xhigh' });
  });
});

describe('FileGoogleAIPlanCredentialStorage', () => {
  it('exposes the stored credential through the OAuth toolkit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'google-ai-plan-toolkit-'));
    try {
      const manager = new GoogleAIPlanOAuthManager({ credentialsDir: join(dir, 'credentials') });
      const key = await createDpopKey();
      await manager.saveCredential({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scope: GOOGLE_AI_PLAN_QUOTA_SCOPE,
        tokenType: 'Bearer',
        dpopPrivateJwk: key.privateJwk,
      });
      const toolkit = new KimiOAuthToolkit({ homeDir: dir });
      const status = await toolkit.status('google-ai-plan');
      expect(status.providers).toContainEqual({
        providerName: 'google-ai-plan',
        hasToken: true,
      });
      const provider = toolkit.tokenProvider('google-ai-plan');
      expect(await provider.getAccessToken()).toBe('access');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('round-trips a credential and removes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'google-ai-plan-storage-'));
    try {
      const file = join(dir, 'credential.json');
      const storage = new FileGoogleAIPlanCredentialStorage(file);
      const key = await createDpopKey();
      const credential: GoogleAIPlanCredential = {
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scope: GOOGLE_AI_PLAN_QUOTA_SCOPE,
        tokenType: 'Bearer',
        email: 'dev@example.com',
        dpopPrivateJwk: key.privateJwk,
        dpopNonce: 'nonce-1',
      };
      await storage.save(credential);
      expect(await storage.load()).toMatchObject({
        accessToken: 'access',
        refreshToken: 'refresh',
        email: 'dev@example.com',
        dpopNonce: 'nonce-1',
      });
      await storage.remove();
      expect(await storage.load()).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
