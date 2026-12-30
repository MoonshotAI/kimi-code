import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes, isError2 } from '#/errors';

import { HttpFetchError, type UrlFetcher, type UrlFetchResult } from '../tools/fetch-url-types';
import { readHttpErrorBody } from '../http-error-body';
import { validateFetchUrl } from './local-fetch-url';

interface BearerTokenProvider {
  getAccessToken(options?: { readonly force?: boolean | undefined }): Promise<string>;
}

export interface MoonshotFetchURLProviderOptions {
  tokenProvider?: BearerTokenProvider;
  apiKey?: string;
  baseUrl: string;
  defaultHeaders?: Record<string, string>;
  customHeaders?: Record<string, string>;
  localFallback: UrlFetcher;
  fetchImpl?: typeof fetch;
  telemetry?: ITelemetryService;
}

export class MoonshotFetchURLProvider implements UrlFetcher {
  private readonly tokenProvider: BearerTokenProvider | undefined;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly defaultHeaders: Record<string, string>;
  private readonly customHeaders: Record<string, string>;
  private readonly localFallback: UrlFetcher;
  private readonly fetchImpl: typeof fetch;
  private readonly telemetry: ITelemetryService;

  constructor(options: MoonshotFetchURLProviderOptions) {
    this.tokenProvider = options.tokenProvider;
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl;
    this.defaultHeaders = options.defaultHeaders ?? {};
    this.customHeaders = options.customHeaders ?? {};
    this.localFallback = options.localFallback;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.telemetry = options.telemetry ?? noopTelemetryService;
  }

  async fetch(
    url: string,
    options?: { toolCallId?: string; signal?: AbortSignal },
  ): Promise<UrlFetchResult> {
    validateFetchUrl(url);
    const attempt: { credentialResolved: boolean } = { credentialResolved: false };
    let remoteError: unknown;
    let errorType: string;
    try {
      const content = await this.fetchViaMoonshot(
        url,
        options?.toolCallId,
        options?.signal,
        attempt,
      );
      if (content.trim().length > 0) return { content, kind: 'extracted' };
      options?.signal?.throwIfAborted();
      remoteError = new Error2(ErrorCodes.WEB_FETCH_FAILED, 'Remote fetch returned an empty response.');
      errorType = 'empty_response';
    } catch (error) {
      if (options?.signal?.aborted === true) throw error;
      remoteError = error;
      errorType = classifyFetchError(error);
    }
    this.telemetry.track2('web_fetch_fallback', {
      error_type: errorType,
      used_api_key: attempt.credentialResolved,
    });
    {
      try {
        return await this.localFallback.fetch(url, options ?? {});
      } catch (localError) {
        const remoteSummary = remoteError instanceof Error ? remoteError.message : String(remoteError);
        const localSummary = localError instanceof Error ? localError.message : String(localError);
        const message = `Remote fetch failed: ${remoteSummary}\nLocal fallback failed: ${localSummary}`;
        const remoteRawBody = remoteError instanceof HttpFetchError ? remoteError.rawErrorBody : undefined;
        if (localError instanceof HttpFetchError) {
          throw new HttpFetchError(localError.status, message, {
            cause: localError,
            rawErrorBody: localError.rawErrorBody ?? remoteRawBody,
          });
        }
        if (remoteError instanceof HttpFetchError) {
          throw new HttpFetchError(remoteError.status, message, {
            cause: localError,
            rawErrorBody: remoteError.rawErrorBody,
          });
        }
        if (localError instanceof Error) {
          localError.message = message;
          localError.cause ??= remoteError;
          throw localError;
        }
        throw new Error(message, { cause: localError });
      }
    }
  }

  private async fetchViaMoonshot(
    url: string,
    toolCallId: string | undefined,
    signal: AbortSignal | undefined,
    attempt: { credentialResolved: boolean },
  ): Promise<string> {
    const bodyJson = JSON.stringify({ url });
    const response = await this.post(bodyJson, toolCallId, signal, attempt);

    if (response.status !== 200) {
      const { message, errorType, rawErrorBody } = await readHttpErrorBody(
        response,
        `Moonshot fetch request failed: HTTP ${String(response.status)}`,
      );
      const retryAfter = response.headers.get('retry-after');
      const detail = retryAfter === null ? message : `${message}\nRetry-After: ${retryAfter.slice(0, 100)}`;
      throw new HttpFetchError(response.status, detail, { errorType, rawErrorBody });
    }
    return response.text();
  }

  private async post(
    bodyJson: string,
    toolCallId: string | undefined,
    signal: AbortSignal | undefined,
    attempt: { credentialResolved: boolean },
  ): Promise<Response> {
    const accessToken = await this.resolveApiKey();
    attempt.credentialResolved = true;
    return this.fetchImpl(this.baseUrl, {
      method: 'POST',
      headers: {
        ...this.defaultHeaders,
        Authorization: `Bearer ${accessToken}`,
        Accept: 'text/markdown',
        'Content-Type': 'application/json',
        ...(toolCallId !== undefined && toolCallId.length > 0
          ? { 'X-Msh-Tool-Call-Id': toolCallId }
          : {}),
        ...this.customHeaders,
      },
      body: bodyJson,
      signal,
    });
  }

  private async resolveApiKey(): Promise<string> {
    if (this.tokenProvider !== undefined) {
      try {
        const token = await this.tokenProvider.getAccessToken();
        if (token.trim().length > 0) return token;
        if (this.apiKey !== undefined && this.apiKey.length > 0) return this.apiKey;
      } catch (error) {
        if (this.apiKey !== undefined && this.apiKey.length > 0) return this.apiKey;
        throw error;
      }
    }
    if (this.apiKey !== undefined && this.apiKey.length > 0) return this.apiKey;
    throw new Error2(
      ErrorCodes.AUTH_TOKEN_MISSING,
      'Moonshot fetch service is not configured: missing API key or token provider.',
    );
  }
}

function classifyFetchError(error: unknown): string {
  if (error instanceof HttpFetchError) return `http_${String(error.status)}`;
  if (isError2(error)) return error.code;
  if (error instanceof Error) return error.name;
  return 'Unknown';
}
