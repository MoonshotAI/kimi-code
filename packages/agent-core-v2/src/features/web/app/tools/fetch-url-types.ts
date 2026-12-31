import { Error2 } from '#/_base/errors/errors';

import { WebErrors } from '../errors';

export type UrlFetchKind = 'passthrough' | 'extracted';

export interface UrlFetchResult {
  readonly content: string;
  readonly kind: UrlFetchKind;
}

export interface UrlFetcher {
  fetch(
    url: string,
    options?: { toolCallId?: string; signal?: AbortSignal },
  ): Promise<UrlFetchResult>;
}

export interface PreservedErrorBody {
  readonly text: string;
  readonly truncated: boolean;
}

export class HttpFetchError extends Error2 {
  override readonly name = 'HttpFetchError';
  readonly status: number;
  readonly rawErrorBody?: PreservedErrorBody;
  constructor(
    status: number,
    message: string,
    options?: {
      cause?: unknown;
      errorType?: string;
      rawErrorBody?: { readonly text: string; readonly truncated: boolean };
    },
  ) {
    super(WebErrors.codes.WEB_FETCH_FAILED, message, {
      details: {
        status,
        ...(options?.errorType === undefined ? {} : { errorType: options.errorType }),
      },
      cause: options?.cause,
    });
    this.status = status;
    this.rawErrorBody = options?.rawErrorBody;
  }
}
