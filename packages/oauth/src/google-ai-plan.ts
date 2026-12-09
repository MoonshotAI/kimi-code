import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';

import { OAuthError, OAuthUnauthorizedError } from './errors';
import {
  createDpopKey,
  dpopJtiForCode,
  dpopProof,
  importDpopKey,
  randomDpopJti,
  type DpopKey,
} from './google-ai-plan-dpop';
import type { FetchLike } from './types';
import { isRecord } from './utils';
import type { ManagedKimiConfigShape, ManagedKimiModelAlias } from './managed-kimi-code';

export const GOOGLE_AI_PLAN_PROVIDER_ID = 'google-ai-plan';
export const GOOGLE_AI_PLAN_CLIENT_ID = process.env['GOOGLE_AI_PLAN_CLIENT_ID'] ?? '';
export const GOOGLE_AI_PLAN_CLIENT_SECRET = process.env['GOOGLE_AI_PLAN_CLIENT_SECRET'] ?? '';
export const GOOGLE_AI_PLAN_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_AI_PLAN_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_AI_PLAN_QUOTA_SCOPE =
  'https://www.googleapis.com/auth/generative-language.peruserquota';
export const GOOGLE_AI_PLAN_SCOPES = [
  'openid',
  'email',
  'profile',
  GOOGLE_AI_PLAN_QUOTA_SCOPE,
] as const;
export const GOOGLE_AI_PLAN_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const GOOGLE_AI_PLAN_INTERACTIONS_PATH = '/interactions:createPerUserQuota';

const GOOGLE_AI_PLAN_REDIRECT_PATH = '/oauth2callback';
const GOOGLE_AI_PLAN_LOGIN_TIMEOUT_MS = 15 * 60 * 1000;

export interface GoogleAIPlanModelDef {
  readonly id: string;
  readonly displayName: string;
  readonly contextLength: number;
  readonly maxOutputTokens: number;
  readonly supportEfforts: readonly string[];
  readonly defaultEffort: string;
}

export const GOOGLE_AI_PLAN_MODELS: readonly GoogleAIPlanModelDef[] = [
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    contextLength: 1_048_576,
    maxOutputTokens: 1_048_576,
    supportEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    contextLength: 1_048_576,
    maxOutputTokens: 1_048_576,
    supportEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    contextLength: 1_048_576,
    maxOutputTokens: 1_048_576,
    supportEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
];

export const GOOGLE_AI_PLAN_DEFAULT_MODEL_ID = 'gemini-4-hydrogen';

export interface ApplyGoogleAIPlanConfigOptions {
  readonly selectedModel?: string;
  readonly thinking?: boolean;
  readonly effort?: string;
}

export function applyGoogleAIPlanConfig(
  config: ManagedKimiConfigShape,
  options: ApplyGoogleAIPlanConfigOptions = {},
): { readonly defaultModel: string; readonly defaultThinking: boolean } {
  const providerKey = GOOGLE_AI_PLAN_PROVIDER_ID;
  const selectedModelId = options.selectedModel ?? GOOGLE_AI_PLAN_DEFAULT_MODEL_ID;
  config.providers[providerKey] = {
    type: 'google-ai-plan',
    oauth: { storage: 'file', key: providerKey },
  };
  const models = config.models ?? {};
  for (const model of GOOGLE_AI_PLAN_MODELS) {
    const alias: ManagedKimiModelAlias = {
      provider: providerKey,
      model: model.id,
      maxContextSize: model.contextLength,
      maxOutputSize: model.maxOutputTokens,
      capabilities: ['image_in', 'video_in', 'audio_in', 'tool_use', 'thinking'],
      displayName: model.displayName,
      supportEfforts: [...model.supportEfforts],
      defaultEffort: model.defaultEffort,
    };
    models[`${providerKey}/${model.id}`] = alias;
  }
  config.models = models;
  const defaultModel = `${providerKey}/${selectedModelId}`;
  config.defaultModel = defaultModel;
  config.thinking = {
    ...config.thinking,
    enabled: options.thinking ?? true,
    effort: options.effort ?? 'high',
  };
  return { defaultModel, defaultThinking: options.thinking ?? true };
}

export interface GoogleAIPlanCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly scope: string;
  readonly tokenType: string;
  readonly email?: string;
  readonly sub?: string;
  readonly dpopPrivateJwk: Record<string, unknown>;
  readonly dpopNonce?: string;
}

const NO_CREDENTIAL: GoogleAIPlanCredential | undefined = undefined;

export interface GoogleAIPlanCredentialStorage {
  load(): Promise<GoogleAIPlanCredential | undefined>;
  save(credential: GoogleAIPlanCredential): Promise<void>;
  remove(): Promise<void>;
}

function credentialFromRecord(record: Record<string, unknown>): GoogleAIPlanCredential | undefined {
  const accessToken = record['accessToken'];
  const refreshToken = record['refreshToken'];
  const dpopPrivateJwk = record['dpopPrivateJwk'];
  if (typeof accessToken !== 'string' || accessToken.length === 0) return undefined;
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) return undefined;
  if (!isRecord(dpopPrivateJwk)) return undefined;
  return {
    accessToken,
    refreshToken,
    expiresAt: typeof record['expiresAt'] === 'number' ? record['expiresAt'] : 0,
    scope: typeof record['scope'] === 'string' ? record['scope'] : '',
    tokenType: typeof record['tokenType'] === 'string' ? record['tokenType'] : 'Bearer',
    ...(typeof record['email'] === 'string' ? { email: record['email'] } : {}),
    ...(typeof record['sub'] === 'string' ? { sub: record['sub'] } : {}),
    dpopPrivateJwk,
    ...(typeof record['dpopNonce'] === 'string' ? { dpopNonce: record['dpopNonce'] } : {}),
  };
}

export class FileGoogleAIPlanCredentialStorage implements GoogleAIPlanCredentialStorage {
  constructor(private readonly filePath: string) {}

  private ensureDir(): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
  }

  load(): Promise<GoogleAIPlanCredential | undefined> {
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf-8');
    } catch {
      return Promise.resolve(NO_CREDENTIAL);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return Promise.resolve(isRecord(parsed) ? credentialFromRecord(parsed) : undefined);
    } catch {
      return Promise.resolve(NO_CREDENTIAL);
    }
  }

  save(credential: GoogleAIPlanCredential): Promise<void> {
    this.ensureDir();
    const tmp = `${this.filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    const data = `${JSON.stringify(credential, null, 2)}\n`;
    writeFileSync(tmp, data, { encoding: 'utf-8', mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.filePath);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    return Promise.resolve();
  }

  remove(): Promise<void> {
    try {
      unlinkSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return Promise.resolve();
  }
}

export interface GoogleAIPlanOAuthOptions {
  readonly storage?: GoogleAIPlanCredentialStorage;
  readonly credentialsDir?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly fetchImpl?: FetchLike;
}

export interface GoogleAIPlanLoginOptions {
  readonly signal?: AbortSignal;
  readonly onAuthUrl?: (url: string) => void;
}

export interface GoogleAIPlanLoginResult {
  readonly credential: GoogleAIPlanCredential;
  readonly email?: string;
}

interface TokenResponse {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly expires_in: number;
  readonly id_token?: string;
  readonly scope?: string;
  readonly token_type?: string;
}

interface TokenResult {
  readonly tokens: TokenResponse;
  readonly nonce?: string;
}

function defaultStorage(options: GoogleAIPlanOAuthOptions): GoogleAIPlanCredentialStorage {
  if (options.storage !== undefined) return options.storage;
  const homeEnv = process.env['HOME'];
  const home = homeEnv !== undefined && homeEnv.length > 0 ? homeEnv : process.env['USERPROFILE'];
  if (home === undefined || home.length === 0) {
    throw new Error(
      'Cannot determine home directory (HOME/USERPROFILE are unset); set KIMI_CODE_HOME or HOME so Google credentials have a place to be stored.',
    );
  }
  const configuredHome = process.env['KIMI_CODE_HOME'];
  const kimiHome =
    configuredHome !== undefined && configuredHome.length > 0
      ? configuredHome
      : join(home, '.kimi-code');
  const credentialsDir = options.credentialsDir ?? join(kimiHome, 'credentials');
  return new FileGoogleAIPlanCredentialStorage(join(credentialsDir, 'google-ai-plan.json'));
}

function decodeIdToken(idToken: string): Record<string, unknown> {
  const payload = idToken.split('.')[1];
  if (payload === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function scopeIncludesQuota(scope: string): boolean {
  return scope.split(' ').includes(GOOGLE_AI_PLAN_QUOTA_SCOPE);
}

export class GoogleAIPlanOAuthManager {
  private readonly storage: GoogleAIPlanCredentialStorage;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: GoogleAIPlanOAuthOptions = {}) {
    this.storage = defaultStorage(options);
    this.clientId =
      options.clientId ?? process.env['GOOGLE_AI_PLAN_CLIENT_ID'] ?? GOOGLE_AI_PLAN_CLIENT_ID;
    this.clientSecret =
      options.clientSecret ??
      process.env['GOOGLE_AI_PLAN_CLIENT_SECRET'] ??
      GOOGLE_AI_PLAN_CLIENT_SECRET;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private requireClientId(): string {
    if (this.clientId.length === 0) {
      throw new OAuthError(
        'GOOGLE_AI_PLAN_CLIENT_ID is not configured; set GOOGLE_AI_PLAN_CLIENT_ID or pass clientId',
      );
    }
    return this.clientId;
  }

  loadCredential(): Promise<GoogleAIPlanCredential | undefined> {
    return this.storage.load();
  }

  async saveCredential(credential: GoogleAIPlanCredential): Promise<void> {
    await this.storage.save(credential);
  }

  async logout(): Promise<void> {
    await this.storage.remove();
  }

  async getValidAccessToken(): Promise<string | undefined> {
    const credential = await this.storage.load();
    if (credential === undefined) return undefined;
    const now = Math.floor(Date.now() / 1000);
    if (credential.expiresAt > 0 && credential.expiresAt - now < 300) {
      const refreshed = await this.refreshCredential(credential);
      await this.storage.save(refreshed);
      return refreshed.accessToken;
    }
    return credential.accessToken;
  }

  async startLoginFlow(options: GoogleAIPlanLoginOptions = {}): Promise<GoogleAIPlanLoginResult> {
    const clientId = this.requireClientId();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('hex');
    const nonce = randomBytes(16).toString('base64url');
    const dpopKey = await createDpopKey();

    return new Promise<GoogleAIPlanLoginResult>((resolve, reject) => {
      const lifecycle: {
        server?: Server;
        timeout?: ReturnType<typeof setTimeout>;
      } = {};
      let settled = false;

      const cleanup = (): void => {
        if (settled) return;
        settled = true;
        if (lifecycle.timeout !== undefined) clearTimeout(lifecycle.timeout);
        options.signal?.removeEventListener('abort', onAbort);
        if (lifecycle.server?.listening === true) {
          lifecycle.server.close();
        }
      };

      const fail = (error: Error): void => {
        cleanup();
        reject(error);
      };

      const onAbort = (): void => {
        fail(new Error('Google login aborted'));
      };

      if (options.signal?.aborted === true) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      lifecycle.timeout = setTimeout(() => {
        fail(
          new OAuthError(
            `Google login timed out after ${GOOGLE_AI_PLAN_LOGIN_TIMEOUT_MS / 1000 / 60} minutes; restart the login to try again.`,
          ),
        );
      }, GOOGLE_AI_PLAN_LOGIN_TIMEOUT_MS);
      lifecycle.timeout.unref?.();

      const handleCallback = async (
        request: IncomingMessage,
        response: ServerResponse,
      ): Promise<void> => {
        let authenticated = false;
        try {
          const url = new URL(request.url ?? '/', 'http://127.0.0.1');
          if (url.pathname !== GOOGLE_AI_PLAN_REDIRECT_PATH) {
            response.writeHead(404);
            response.end('Not Found');
            return;
          }
          if (url.searchParams.get('state') !== state) {
            response.writeHead(400);
            response.end('State mismatch');
            return;
          }
          authenticated = true;
          const error = url.searchParams.get('error');
          if (error !== null) {
            response.writeHead(400);
            response.end(`Authorization failed: ${error}`);
            fail(new Error(`Google authorization returned error: ${error}`));
            return;
          }
          const code = url.searchParams.get('code');
          if (code === null) {
            response.writeHead(400);
            response.end('Missing authorization code');
            fail(new Error('No authorization code returned from Google'));
            return;
          }
          const address = lifecycle.server?.address();
          if (address === null || address === undefined || typeof address === 'string') {
            fail(new Error('Google login callback server is not listening'));
            return;
          }
          const redirectUri = `http://127.0.0.1:${String(address.port)}${GOOGLE_AI_PLAN_REDIRECT_PATH}`;
          const credential = await this.exchangeCode({
            code,
            verifier,
            redirectUri,
            nonce,
            dpopKey,
          });
          await this.storage.save(credential);
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('Google authorization complete. You can close this tab.');
          cleanup();
          resolve({ credential, ...(credential.email === undefined ? {} : { email: credential.email }) });
        } catch (error) {
          if (!authenticated) {
            try {
              response.writeHead(500);
              response.end('Bad Request');
            } catch {
              return;
            }
            return;
          }
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      };

      lifecycle.server = createServer((request, response) => {
        void handleCallback(request, response);
      });
      lifecycle.server.on('error', (error) => {
        fail(error);
      });
      lifecycle.server.listen(0, '127.0.0.1', () => {
        const address = lifecycle.server?.address();
        if (address === null || address === undefined || typeof address === 'string') {
          fail(new Error('Could not start the Google login callback server'));
          return;
        }
        const redirectUri = `http://127.0.0.1:${String(address.port)}${GOOGLE_AI_PLAN_REDIRECT_PATH}`;
        const authUrl = `${GOOGLE_AI_PLAN_AUTH_ENDPOINT}?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: GOOGLE_AI_PLAN_SCOPES.join(' '),
          access_type: 'offline',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          nonce,
          prompt: 'consent',
        }).toString()}`;
        options.onAuthUrl?.(authUrl);
      });
    });
  }

  private async exchangeCode(input: {
    readonly code: string;
    readonly verifier: string;
    readonly redirectUri: string;
    readonly nonce: string;
    readonly dpopKey: DpopKey;
  }): Promise<GoogleAIPlanCredential> {
    const result = await this.postToken(
      {
        grant_type: 'authorization_code',
        code: input.code,
        code_verifier: input.verifier,
        redirect_uri: input.redirectUri,
      },
      input.dpopKey,
      dpopJtiForCode(input.code),
    );
    const tokens = result.tokens;
    if (tokens.refresh_token === undefined || tokens.refresh_token.length === 0) {
      throw new OAuthError('Google did not return a refresh token; sign in again and approve offline access.');
    }
    const scope = tokens.scope ?? GOOGLE_AI_PLAN_SCOPES.join(' ');
    if (!scopeIncludesQuota(scope)) {
      throw new OAuthError('Google did not grant the per-user quota scope; sign in again and approve access.');
    }
    let email: string | undefined;
    let sub: string | undefined;
    if (tokens.id_token !== undefined) {
      const claims = decodeIdToken(tokens.id_token);
      if (
        claims['aud'] !== this.clientId ||
        claims['nonce'] !== input.nonce ||
        (typeof claims['exp'] === 'number' && claims['exp'] * 1000 < Date.now() - 60_000)
      ) {
        throw new OAuthError('Google returned an unexpected identity; sign in again.');
      }
      if (typeof claims['email'] === 'string') email = claims['email'];
      if (typeof claims['sub'] === 'string') sub = claims['sub'];
    }
    const credential: GoogleAIPlanCredential = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
      scope,
      tokenType: tokens.token_type ?? 'Bearer',
      ...(email === undefined ? {} : { email }),
      ...(sub === undefined ? {} : { sub }),
      dpopPrivateJwk: input.dpopKey.privateJwk,
      dpopNonce: result.nonce,
    };
    return this.refreshCredential(credential);
  }

  private async refreshCredential(
    credential: GoogleAIPlanCredential,
  ): Promise<GoogleAIPlanCredential> {
    const key = await importDpopKey(credential.dpopPrivateJwk);
    const result = await this.postToken(
      {
        grant_type: 'refresh_token',
        refresh_token: credential.refreshToken,
      },
      key,
      randomDpopJti(),
      credential.dpopNonce,
    );
    const tokens = result.tokens;
    return {
      ...credential,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? credential.refreshToken,
      expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
      scope: tokens.scope ?? credential.scope,
      tokenType: tokens.token_type ?? credential.tokenType,
      dpopNonce: result.nonce ?? credential.dpopNonce,
    };
  }

  private async postToken(
    form: Record<string, string>,
    key: DpopKey,
    jti: string,
    initialNonce?: string,
  ): Promise<TokenResult> {
    const clientId = this.requireClientId();
    let nonce = initialNonce;
    let iat: number | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const proof = await dpopProof(key, GOOGLE_AI_PLAN_TOKEN_ENDPOINT, {
        jti: attempt === 0 ? jti : randomDpopJti(),
        nonce,
        iat,
      });
      const bodyParams: Record<string, string> = {
        ...form,
        client_id: clientId,
      };
      if (this.clientSecret.length > 0) {
        bodyParams['client_secret'] = this.clientSecret;
      }
      const response = await this.fetchImpl(GOOGLE_AI_PLAN_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          DPoP: proof,
        },
        body: new URLSearchParams(bodyParams).toString(),
      });
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      const record = isRecord(parsed) ? parsed : {};
      if (response.ok) {
        const accessToken = record['access_token'];
        if (typeof accessToken !== 'string' || accessToken.length === 0) {
          throw new OAuthError('Google token response is missing access_token');
        }
        const expiresIn = record['expires_in'];
        if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
          throw new OAuthError('Google token response has an invalid expires_in');
        }
        return {
          tokens: {
            access_token: accessToken,
            ...(typeof record['refresh_token'] === 'string'
              ? { refresh_token: record['refresh_token'] }
              : {}),
            expires_in: expiresIn,
            ...(typeof record['id_token'] === 'string' ? { id_token: record['id_token'] } : {}),
            ...(typeof record['scope'] === 'string' ? { scope: record['scope'] } : {}),
            ...(typeof record['token_type'] === 'string'
              ? { token_type: record['token_type'] }
              : {}),
          },
          nonce: response.headers.get('DPoP-Nonce') ?? nonce,
        };
      }
      const error = typeof record['error'] === 'string' ? record['error'] : '';
      if (error === 'use_dpop_nonce') {
        const header = response.headers.get('DPoP-Nonce');
        if (header !== null) {
          nonce = header;
          continue;
        }
      }
      if (error === 'invalid_dpop_proof' && iat === undefined) {
        const date = response.headers.get('Date');
        if (date !== null) {
          const parsedDate = Date.parse(date);
          if (!Number.isNaN(parsedDate)) {
            iat = Math.floor(parsedDate / 1000);
            continue;
          }
        }
      }
      if (error === 'invalid_grant' || error === 'unauthorized_client') {
        throw new OAuthUnauthorizedError(
          `Google AI plan sign-in expired or was revoked (${error}); run the login again.`,
        );
      }
      throw new OAuthError(`Google token request failed (HTTP ${response.status}): ${text}`);
    }
    throw new OAuthError('Google token request retries exhausted');
  }
}

export type GoogleAIPlanThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface GoogleAIPlanGenerationConfig {
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly seed?: number;
  readonly stopSequences?: readonly string[];
  readonly thinkingLevel?: GoogleAIPlanThinkingLevel;
  readonly thinkingSummaries?: 'auto' | 'none';
  readonly toolChoice?:
    | 'auto'
    | 'any'
    | 'none'
    | { readonly allowed_tools: { readonly mode: 'any'; readonly tools: readonly string[] } };
}

export interface GoogleAIPlanFunctionTool {
  readonly type: 'function';
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface GoogleAIPlanTextContent {
  readonly type: 'text';
  readonly text: string;
}

export type GoogleAIPlanInputStep =
  | {
      readonly type: 'user_input' | 'model_output';
      readonly content: readonly GoogleAIPlanTextContent[];
    }
  | {
      readonly type: 'thought';
      readonly signature?: string;
      readonly summary?: readonly GoogleAIPlanTextContent[];
    }
  | {
      readonly type: 'function_call';
      readonly id: string;
      readonly name: string;
      readonly arguments: unknown;
      readonly signature?: string;
    }
  | {
      readonly type: 'function_result';
      readonly call_id: string;
      readonly name: string;
      readonly result: unknown;
      readonly is_error?: boolean;
    };

export interface GoogleAIPlanInteractionRequest {
  readonly model: string;
  readonly input: readonly GoogleAIPlanInputStep[];
  readonly systemInstruction?: string;
  readonly tools?: readonly GoogleAIPlanFunctionTool[];
  readonly generationConfig?: GoogleAIPlanGenerationConfig;
  readonly store?: boolean;
  readonly previousInteractionId?: string;
  readonly continuationToken?: string;
  readonly serviceTier?: 'standard' | 'priority' | 'flex' | 'deferred';
  readonly safetySettings?: readonly { readonly type: string; readonly threshold: string }[];
}

export type GoogleAIPlanStreamEvent = Record<string, unknown>;

export class GoogleAIPlanApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Google AI plan request failed (HTTP ${status}): ${body}`);
    this.name = 'GoogleAIPlanApiError';
  }
}

export interface GoogleAIPlanInteractionsClientOptions {
  readonly oauth: GoogleAIPlanOAuthManager;
  readonly fetchImpl?: FetchLike;
  readonly userAgent?: string;
}

function toWireRequest(request: GoogleAIPlanInteractionRequest): Record<string, unknown> {
  const generation = request.generationConfig;
  return {
    model: request.model,
    input: request.input,
    stream: true,
    store: request.store ?? false,
    previous_interaction_id: request.previousInteractionId,
    continuation_token: request.continuationToken,
    system_instruction: request.systemInstruction,
    service_tier: request.serviceTier,
    safety_settings: request.safetySettings,
    tools: request.tools,
    generation_config: {
      max_output_tokens: generation?.maxOutputTokens,
      temperature: generation?.temperature,
      top_p: generation?.topP,
      seed: generation?.seed,
      stop_sequences: generation?.stopSequences,
      thinking_level: generation?.thinkingLevel,
      thinking_summaries: generation?.thinkingSummaries,
      tool_choice: generation?.toolChoice,
    },
  };
}

export class GoogleAIPlanInteractionsClient {
  private readonly oauth: GoogleAIPlanOAuthManager;
  private readonly fetchImpl: FetchLike;
  private readonly userAgent: string;

  constructor(options: GoogleAIPlanInteractionsClientOptions) {
    this.oauth = options.oauth;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.userAgent = options.userAgent ?? 'kimi-code/0.0.0';
  }

  async *stream(
    request: GoogleAIPlanInteractionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<GoogleAIPlanStreamEvent> {
    const accessToken = await this.oauth.getValidAccessToken();
    if (accessToken === undefined) {
      throw new OAuthUnauthorizedError('Google AI plan sign-in is required; run the login first.');
    }
    const response = await this.fetchImpl(
      `${GOOGLE_AI_PLAN_API_BASE_URL}${GOOGLE_AI_PLAN_INTERACTIONS_PATH}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'User-Agent': this.userAgent,
        },
        body: JSON.stringify(toWireRequest(request)),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (!response.ok) {
      throw new GoogleAIPlanApiError(response.status, await response.text());
    }
    const reader = response.body?.getReader();
    if (reader === undefined) return;
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value as Uint8Array, { stream: true });
      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith('data:') && !line.startsWith('{')) continue;
        const data = line.startsWith('data:') ? line.slice(5).trim() : line;
        if (data.length === 0 || data === '[DONE]') continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch (error) {
          throw new Error(`Invalid Google AI plan stream event: ${data}`, { cause: error });
        }
        if (isRecord(parsed)) yield parsed;
      }
    }
  }
}
