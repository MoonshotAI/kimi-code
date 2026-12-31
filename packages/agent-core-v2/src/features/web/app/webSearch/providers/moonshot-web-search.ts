import type { WebSearchProvider, WebSearchResult } from '#/features/web/tools/web-search/web-search';
import { isPlainObject } from '#/app/config/configPure';
import { Error2, ErrorCodes } from '#/errors';
import { boundedHttpErrorDetail, readHttpErrorBody } from '../../http-error-body';

export interface BearerTokenProvider {
  getAccessToken(options?: { readonly force?: boolean | undefined }): Promise<string>;
}

export interface MoonshotWebSearchProviderOptions {
  tokenProvider?: BearerTokenProvider;
  apiKey?: string;
  baseUrl: string;
  defaultHeaders?: Record<string, string>;
  customHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export class MoonshotWebSearchProvider implements WebSearchProvider {
  private readonly tokenProvider: BearerTokenProvider | undefined;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly defaultHeaders: Record<string, string>;
  private readonly customHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MoonshotWebSearchProviderOptions) {
    this.tokenProvider = options.tokenProvider;
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl;
    this.defaultHeaders = options.defaultHeaders ?? {};
    this.customHeaders = options.customHeaders ?? {};
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async search(
    query: string,
    options?: {
      toolCallId?: string;
      signal?: AbortSignal;
    },
  ): Promise<WebSearchResult[]> {
    const body = { text_query: query, search_mode: 'links' };
    const bodyJson = JSON.stringify(body);

    const toolCallId = options?.toolCallId;
    const response = await this.post(bodyJson, toolCallId, options?.signal);

    if (response.status !== 200) {
      const body = await readHttpErrorBody(response);
      const detail = boundedHttpErrorDetail(body);
      const retryAfter = response.headers.get('retry-after');
      const suffix = retryAfter === null ? '' : ` Retry-After: ${retryAfter.slice(0, 100)}`;
      throw new Error2(
        ErrorCodes.WEB_FETCH_FAILED,
        `Moonshot search request failed: HTTP ${String(response.status)}. ${detail}${suffix}`.trim(),
        {
          details: {
            status: response.status,
            ...(body.errorType === undefined ? {} : { errorType: body.errorType }),
          },
        },
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (cause) {
      if (options?.signal?.aborted || !(cause instanceof SyntaxError)) throw cause;
      throw new Error2(ErrorCodes.WEB_FETCH_FAILED, 'Invalid search response: malformed JSON.', { cause });
    }
    const raw = isPlainObject(json) ? json['search_results'] : undefined;
    if (!Array.isArray(raw)) {
      throw new Error2(ErrorCodes.WEB_FETCH_FAILED, 'Invalid search response: expected a search_results array.');
    }

    const results: WebSearchResult[] = [];
    for (const item of raw) {
      if (!isPlainObject(item)) continue;
      const title = typeof item['title'] === 'string' ? item['title'] : '';
      const url = typeof item['url'] === 'string' ? item['url'] : '';
      if (!title.trim() && !url.trim()) continue;
      const snippet = typeof item['snippet'] === 'string' ? item['snippet'] : '';
      const result: WebSearchResult = { title, url, snippet };
      const date = item['date'];
      const siteName = item['site_name'];
      if (typeof date === 'string' && date.length > 0) result.date = date;
      if (typeof siteName === 'string' && siteName.length > 0) result.siteName = siteName;
      results.push(result);
    }
    return results;
  }

  private async post(
    bodyJson: string,
    toolCallId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const accessToken = await this.resolveApiKey();
    return this.fetchImpl(this.baseUrl, {
      method: 'POST',
      headers: {
        ...this.defaultHeaders,
        Authorization: `Bearer ${accessToken}`,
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
      } catch (error) {
        if (this.apiKey !== undefined && this.apiKey.length > 0) return this.apiKey;
        throw error;
      }
    }
    if (this.apiKey !== undefined && this.apiKey.length > 0) return this.apiKey;
    throw new Error2(
      ErrorCodes.AUTH_TOKEN_MISSING,
      'Moonshot search service is not configured: missing API key or token provider.',
    );
  }
}
