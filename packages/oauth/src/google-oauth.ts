import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

import { OAuthError, OAuthUnauthorizedError } from './errors';
import {
  GOOGLE_GEMINI_DEFAULT_MODEL_ID,
  GOOGLE_GEMINI_DEFAULT_MODELS,
  GOOGLE_GEMINI_PROVIDER_ID,
  type GoogleGeminiModelDef,
} from './google-models';
import type { ManagedKimiConfigShape, ManagedKimiModelAlias } from './managed-kimi-code';
import { FileTokenStorage, type TokenStorage } from './storage';
import type { TokenInfo } from './types';

export {
  GOOGLE_GEMINI_DEFAULT_MODEL_ID,
  GOOGLE_GEMINI_DEFAULT_MODELS,
  GOOGLE_GEMINI_PROVIDER_ID,
  type GoogleGeminiModelDef,
};

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

// Default Google OAuth Client for native/desktop applications.
// Can be customized via GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables.
//
// The pair below is the well-known installed-client credential published by
// google-gemini-cli (Apache-2.0) — the same client that issues the credentials
// found in ~/.gemini/oauth_creds.json, so tokens obtained through our own login
// flow AND imported Antigravity/gemini-cli credentials both refresh against
// their issuing client. The previously embedded id did not exist on Google's
// side; every token exchange and refresh failed with 401 "invalid_client:
// The OAuth client was not found."
export const GOOGLE_DEFAULT_CLIENT_ID =
  process.env['GOOGLE_CLIENT_ID'] ||
  '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com';
export const GOOGLE_DEFAULT_CLIENT_SECRET =
  process.env['GOOGLE_CLIENT_SECRET'] || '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';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/generative-language',
  'https://www.googleapis.com/auth/cloud-platform',
  'openid',
  'email',
  'profile',
];

// Local wall-clock budget for the browser login flow, mirroring the device
// flow's 15 min deadline in oauth-manager.ts.
const GOOGLE_LOGIN_TIMEOUT_MS = 15 * 60 * 1000;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `expires_in` as a positive, finite number of seconds. An absent field keeps
 * the documented fallback; a present-but-unusable one is rejected instead of
 * being coerced: `Math.floor(Date.now() / 1000) + NaN` is a NaN `expiresAt`,
 * and `expiresAt > 0` is false for NaN, so every later refresh check would be
 * skipped and the already-expired access token served until the user re-logs
 * in — with no error anywhere.
 */
function googleExpiresIn(data: Record<string, unknown>, fallback: number): number {
  const raw = data['expires_in'];
  if (raw === undefined || raw === null) return fallback;
  const expiresIn = Number(raw);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new OAuthError('Google token response has an invalid expires_in');
  }
  return expiresIn;
}

export interface GoogleOAuthOptions {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scopes?: readonly string[];
  readonly storage?: TokenStorage;
  readonly credentialsDir?: string;
}

export interface GoogleDeviceAuthorization {
  readonly authUrl: string;
  readonly codeVerifier: string;
  readonly state: string;
  readonly port: number;
}

export interface GoogleLoginResult {
  readonly token: TokenInfo;
  readonly providerName: string;
  readonly email?: string;
}

export class GoogleOAuthManager {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scopes: readonly string[];
  private readonly storage: TokenStorage;
  public readonly tokenName = GOOGLE_GEMINI_PROVIDER_ID;

  constructor(options: GoogleOAuthOptions = {}) {
    this.clientId = options.clientId ?? GOOGLE_DEFAULT_CLIENT_ID;
    this.clientSecret = options.clientSecret ?? GOOGLE_DEFAULT_CLIENT_SECRET;
    this.scopes = options.scopes ?? GOOGLE_SCOPES;
    if (options.storage !== undefined) {
      this.storage = options.storage;
    } else {
      const home = process.env['HOME'] || process.env['USERPROFILE'];
      if (home === undefined || home.length === 0) {
        throw new Error(
          'Cannot determine home directory (HOME/USERPROFILE are unset); set KIMI_CODE_HOME or HOME so Google OAuth credentials have a place to be stored.',
        );
      }
      const kimiHome = process.env['KIMI_CODE_HOME'] || join(home, '.kimi-code');
      const credentialsDir = options.credentialsDir ?? join(kimiHome, 'credentials');
      this.storage = new FileTokenStorage(credentialsDir);
    }
  }

  async loadToken(): Promise<TokenInfo | undefined> {
    return this.storage.load(this.tokenName);
  }

  async saveToken(token: TokenInfo): Promise<void> {
    await this.storage.save(this.tokenName, token);
  }

  async logout(): Promise<void> {
    await this.storage.remove(this.tokenName);
  }

  async hasToken(): Promise<boolean> {
    const token = await this.loadToken();
    return token !== undefined && token.accessToken.length > 0;
  }

  private inFlightGetValidAccessToken: Promise<string | undefined> | undefined;

  async getValidAccessToken(): Promise<string | undefined> {
    const current = this.inFlightGetValidAccessToken;
    if (current !== undefined) return current;
    const promise = this.doGetValidAccessToken().finally(() => {
      if (this.inFlightGetValidAccessToken === promise) {
        this.inFlightGetValidAccessToken = undefined;
      }
    });
    this.inFlightGetValidAccessToken = promise;
    return promise;
  }

  private async doGetValidAccessToken(): Promise<string | undefined> {
    let token = await this.loadToken();
    if (!token) {
      token = await this.importAntigravityCredentials();
      if (!token) return undefined;
    }

    const now = Math.floor(Date.now() / 1000);
    // Refresh if within 5 minutes of expiration
    if (token.expiresAt > 0 && token.expiresAt - now < 300) {
      if (token.refreshToken.length === 0) {
        throw new OAuthUnauthorizedError(
          'Google (Gemini) access token is expired and has no refresh_token; run /login to re-authenticate.',
        );
      }
      try {
        const refreshed = await this.refreshToken(token.refreshToken);
        await this.saveToken(refreshed);
        return refreshed.accessToken;
      } catch (error) {
        console.warn(`[google-oauth] Token refresh failed: ${errorText(error)}`);
        try {
          // Refresh failed (e.g. imported client token). Try re-reading
          // Antigravity credentials WITHOUT persisting: a transient refresh
          // failure must not let an unrelated (possibly stale) file overwrite
          // the credential that is still valid. Only a token that passes the
          // usability check below is written.
          const synced = await this.importAntigravityCredentials({ persist: false });
          // Re-read the clock here: the failed refresh above is a network
          // round-trip that can take minutes, and the 5-minute usability
          // margin has to be measured against now — measuring it against the
          // timestamp taken before the refresh accepted a token that was
          // already about to expire.
          const currentNow = Math.floor(Date.now() / 1000);
          if (
            synced &&
            synced.accessToken.length > 0 &&
            (synced.expiresAt === 0 || synced.expiresAt - currentNow >= 300)
          ) {
            console.warn(
              '[google-oauth] Falling back to freshly imported Antigravity credentials.',
            );
            await this.saveToken(synced);
            return synced.accessToken;
          }
        } catch (syncError) {
          console.warn(
            `[google-oauth] Antigravity credential import failed: ${errorText(syncError)}`,
          );
        }
        throw new OAuthUnauthorizedError(
          `Google (Gemini) access token refresh failed (${errorText(error)}); run /login to re-authenticate.`,
        );
      }
    }
    return token.accessToken.length > 0 ? token.accessToken : undefined;
  }

  async refreshToken(refreshToken: string): Promise<TokenInfo> {
    const params = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    if (this.clientSecret.length > 0) {
      params.set('client_secret', this.clientSecret);
    }

    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google token refresh failed (HTTP ${res.status}): ${text}`);
    }

    const data = (await res.json()) as Record<string, unknown>;
    const accessToken = typeof data['access_token'] === 'string' ? data['access_token'] : '';
    // A 200 without the load-bearing field must not be persisted: saving an
    // empty access_token logs the user out silently (`hasToken()` turns false
    // and the next request sends `Bearer `), which is exactly what the
    // authorization-code path below already refuses.
    if (accessToken.length === 0) {
      throw new OAuthError('Google token refresh response missing access_token');
    }
    const expiresIn = googleExpiresIn(data, 3600);
    const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
    const scope = typeof data['scope'] === 'string' ? data['scope'] : this.scopes.join(' ');
    const tokenType = typeof data['token_type'] === 'string' ? data['token_type'] : 'Bearer';

    return {
      accessToken,
      refreshToken:
        typeof data['refresh_token'] === 'string' ? data['refresh_token'] : refreshToken,
      expiresAt,
      scope,
      tokenType,
      expiresIn,
    };
  }

  async startLoginFlow(
    options: {
      readonly signal?: AbortSignal;
      readonly onAuthUrl?: (data: GoogleDeviceAuthorization) => void;
    } = {},
  ): Promise<GoogleLoginResult> {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = new Bun.CryptoHasher('sha256').update(codeVerifier).digest('base64url');
    const state = randomBytes(16).toString('hex');

    return new Promise((resolve, reject) => {
      let server: Server | undefined;
      let cleanupDone = false;
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => {
        cleanup();
        reject(new Error('Google login aborted'));
      };

      const cleanup = (): void => {
        if (cleanupDone) return;
        cleanupDone = true;
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        // A caller-owned signal usually outlives this flow (one per session),
        // so the listener must not stay attached after the flow settled.
        options.signal?.removeEventListener('abort', onAbort);
        if (server) {
          try {
            server.close();
          } catch {
            /* ignore */
          }
        }
      };

      // Overall deadline: never leave a pending callback server behind if
      // the user never completes the browser flow.
      timeoutTimer = setTimeout(() => {
        cleanup();
        reject(
          new OAuthError(
            `Google login timed out after ${GOOGLE_LOGIN_TIMEOUT_MS / 1000 / 60} minutes; restart the login to try again.`,
          ),
        );
      }, GOOGLE_LOGIN_TIMEOUT_MS);
      timeoutTimer.unref?.();

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const handleCallback = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        // Only a callback carrying the state this instance generated is
        // authenticated (RFC 6749 §4.1.2.1: `state` is echoed on every
        // authorization response, error redirects included). Anything else
        // that reaches the loopback port — a stray tab, a link scanner, a page
        // probing local ports — may answer its own request but must never end
        // the flow, or such a request could cancel a login the user is
        // completing in another tab. The flow still completes only on the
        // matching state, and the 15-minute deadline still bounds it.
        let authenticated = false;
        try {
          const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1`);
          if (reqUrl.pathname !== '/oauth2callback') {
            res.writeHead(404);
            res.end('Not Found');
            return;
          }

          const returnedState = reqUrl.searchParams.get('state');
          if (returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body><h2>CSRF State Mismatch</h2></body></html>');
            return;
          }
          authenticated = true;

          const error = reqUrl.searchParams.get('error');
          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              `<html><body><h2>Google 授权失败 / Authorization Failed</h2><p>${escapeHtml(error)}</p></body></html>`,
            );
            cleanup();
            reject(new Error(`Google authorization returned error: ${error}`));
            return;
          }

          const code = reqUrl.searchParams.get('code');
          if (!code) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body><h2>Missing authorization code</h2></body></html>');
            cleanup();
            reject(new Error('No authorization code returned from Google'));
            return;
          }

          // Exchange code for token
          const redirectUri = `http://localhost:${(server?.address() as { port: number })?.port}/oauth2callback`;
          const tokenParams = new URLSearchParams({
            client_id: this.clientId,
            code,
            code_verifier: codeVerifier,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          });
          if (this.clientSecret.length > 0) {
            tokenParams.set('client_secret', this.clientSecret);
          }

          const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: tokenParams.toString(),
          });

          if (!tokenRes.ok) {
            const errBody = await tokenRes.text();
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              `<html><body><h2>Token exchange failed</h2><p>${escapeHtml(errBody)}</p></body></html>`,
            );
            cleanup();
            reject(new Error(`Google token exchange failed (HTTP ${tokenRes.status}): ${errBody}`));
            return;
          }

          const tokenData = (await tokenRes.json()) as Record<string, unknown>;
          const accessToken =
            typeof tokenData['access_token'] === 'string' ? tokenData['access_token'] : '';
          // Reject responses missing the load-bearing field instead of
          // persisting an empty access_token that fails mysteriously later.
          if (accessToken.length === 0) {
            res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              '<html><body><h2>Token exchange failed</h2><p>Google response is missing access_token.</p></body></html>',
            );
            cleanup();
            reject(new OAuthError('Google token exchange response missing access_token'));
            return;
          }
          const refreshToken =
            typeof tokenData['refresh_token'] === 'string' ? tokenData['refresh_token'] : '';
          const expiresIn = googleExpiresIn(tokenData, 3600);
          const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
          const scope =
            typeof tokenData['scope'] === 'string' ? tokenData['scope'] : this.scopes.join(' ');
          const tokenType =
            typeof tokenData['token_type'] === 'string' ? tokenData['token_type'] : 'Bearer';

          const token: TokenInfo = {
            accessToken,
            refreshToken,
            expiresAt,
            scope,
            tokenType,
            expiresIn,
          };

          await this.saveToken(token);

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <!DOCTYPE html>
            <html lang="zh-CN">
            <head>
              <meta charset="utf-8">
              <title>Google 授权成功</title>
              <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; }
                .card { background: #1e293b; padding: 40px 48px; border-radius: 16px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; max-width: 420px; }
                h2 { color: #38bdf8; margin-top: 0; font-size: 24px; }
                p { color: #94a3b8; font-size: 15px; line-height: 1.6; }
                .btn { display: inline-block; margin-top: 16px; padding: 10px 20px; background: #38bdf8; color: #0f172a; border-radius: 8px; text-decoration: none; font-weight: 600; }
              </style>
            </head>
            <body>
              <div class="card">
                <h2>🎉 Google 授权成功！</h2>
                <p>Kimi Code 已成功绑定您的 Google 账号（Gemini Pro）。<br>您可以关闭此标签页并返回终端继续编程。</p>
              </div>
            </body>
            </html>
          `);

          cleanup();
          resolve({
            token,
            providerName: GOOGLE_GEMINI_PROVIDER_ID,
          });
        } catch (error) {
          if (!authenticated) {
            // Still an unauthenticated request: answer it and keep the flow
            // alive. Only the matching state may end a pending login.
            try {
              res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
              res.end('<html><body><h2>Bad Request</h2></body></html>');
            } catch {
              /* the connection is gone; nothing else to answer */
            }
            return;
          }
          cleanup();
          reject(error);
        }
      };

      server = createServer((req, res) => {
        void handleCallback(req, res);
      });

      server.listen(0, '127.0.0.1', () => {
        const addr = server?.address() as { port: number };
        const port = addr.port;
        // Redirect host mirrors gemini-cli (localhost, not the raw loopback IP)
        // so Google's allowed-redirect matching accepts the installed client.
        const redirectUri = `http://localhost:${port}/oauth2callback`;

        const authParams = new URLSearchParams({
          client_id: this.clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: this.scopes.join(' '),
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state,
          access_type: 'offline',
          prompt: 'consent',
        });

        const authUrl = `${GOOGLE_AUTH_ENDPOINT}?${authParams.toString()}`;

        options.onAuthUrl?.({
          authUrl,
          codeVerifier,
          state,
          port,
        });
      });

      server.on('error', (err) => {
        cleanup();
        reject(err);
      });
    });
  }

  /**
   * Checks if Google Antigravity credentials exist locally (~/.gemini/oauth_creds.json).
   */
  static detectAntigravityCredentials(): {
    readonly available: boolean;
    readonly email?: string;
    readonly credsPath?: string;
  } {
    const home = process.env['HOME'] || process.env['USERPROFILE'] || '';
    if (!home) return { available: false };
    const credsPath = join(home, '.gemini', 'oauth_creds.json');
    const accountsPath = join(home, '.gemini', 'google_accounts.json');
    if (!existsSync(credsPath)) return { available: false };

    let email: string | undefined;
    if (existsSync(accountsPath)) {
      try {
        const raw = readFileSync(accountsPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.active === 'string') {
          email = parsed.active;
        }
      } catch {}
    }

    return {
      available: true,
      email,
      credsPath,
    };
  }

  /**
   * Imports existing credentials from Google Antigravity (~/.gemini/oauth_creds.json)
   * into Kimi Code's credentials store.
   */
  async importAntigravityCredentials(
    options: { persist?: boolean } = {},
  ): Promise<TokenInfo | undefined> {
    const detection = GoogleOAuthManager.detectAntigravityCredentials();
    if (!detection.available || !detection.credsPath) return undefined;

    try {
      const raw = readFileSync(detection.credsPath, 'utf8');
      const creds = JSON.parse(raw);
      if (!creds || typeof creds.access_token !== 'string') return undefined;

      const expiresAt = creds.expiry_date
        ? Math.floor(creds.expiry_date / 1000)
        : Math.floor(Date.now() / 1000) + 3600;
      const expiresIn = Math.max(expiresAt - Math.floor(Date.now() / 1000), 0);

      // Never overwrite a stored refresh token with an empty one: the imported
      // file legitimately has none when it was written by a client that only
      // holds an access token, and the stored one is what keeps the user logged
      // in after the imported access token expires.
      const existing = await this.loadToken().catch(() => undefined);
      const importedRefreshToken =
        typeof creds.refresh_token === 'string' && creds.refresh_token.length > 0
          ? creds.refresh_token
          : (existing?.refreshToken ?? '');
      const tokenInfo: TokenInfo = {
        accessToken: creds.access_token,
        refreshToken: importedRefreshToken,
        tokenType: creds.token_type ?? 'Bearer',
        expiresAt,
        expiresIn,
        scope: creds.scope ?? '',
      };

      // `persist: false` lets a caller validate the imported token BEFORE it
      // reaches storage — an unused-but-valid file must not be able to replace
      // a working credential.
      if (options.persist ?? true) await this.saveToken(tokenInfo);
      return tokenInfo;
    } catch (error) {
      throw new OAuthError(
        `Failed to import Google Antigravity credentials from ${detection.credsPath}: ${errorText(error)}`,
        { cause: error },
      );
    }
  }
}

export function applyGoogleGeminiConfig(
  config: ManagedKimiConfigShape,
  options: {
    readonly authType: 'oauth' | 'api_key';
    readonly apiKey?: string;
    readonly models?: readonly GoogleGeminiModelDef[];
    readonly selectedModel?: string;
    readonly thinking?: boolean;
    readonly effort?: string;
  },
): { readonly defaultModel: string; readonly defaultThinking: boolean } {
  const providerKey = GOOGLE_GEMINI_PROVIDER_ID;
  const models = options.models ?? GOOGLE_GEMINI_DEFAULT_MODELS;
  const selectedModelId = options.selectedModel ?? GOOGLE_GEMINI_DEFAULT_MODEL_ID;
  const defaultModelKey = `${providerKey}/${selectedModelId}`;

  config.providers[providerKey] = {
    type: 'google-genai',
    ...(options.authType === 'oauth'
      ? {
          oauth: {
            storage: 'file',
            key: providerKey,
          },
        }
      : {}),
    ...(options.apiKey !== undefined && options.apiKey.length > 0
      ? { apiKey: options.apiKey }
      : {}),
  };

  const existingModels = config.models ?? {};
  for (const model of models) {
    const aliasKey = `${providerKey}/${model.id}`;
    const caps: string[] = ['image_in', 'video_in', 'tool_use'];
    if (model.supportsReasoning) {
      caps.push('thinking');
    }
    const alias: ManagedKimiModelAlias = {
      provider: providerKey,
      model: model.id,
      maxContextSize: model.contextLength,
      capabilities: caps,
      displayName: model.displayName,
      ...(model.supportEfforts !== undefined ? { supportEfforts: [...model.supportEfforts] } : {}),
      ...(model.defaultEffort !== undefined ? { defaultEffort: model.defaultEffort } : {}),
    };
    existingModels[aliasKey] = alias;
  }

  config.models = existingModels;
  config.defaultModel = defaultModelKey;
  config.thinking = {
    ...config.thinking,
    enabled: options.thinking ?? true,
    ...(options.effort !== undefined ? { effort: options.effort } : { effort: 'high' }),
  };

  return { defaultModel: defaultModelKey, defaultThinking: options.thinking ?? true };
}
