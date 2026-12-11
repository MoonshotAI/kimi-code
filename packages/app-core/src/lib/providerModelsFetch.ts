import {
  buildModelsRequestHeaders,
  buildModelsUrlCandidates,
  classifyModelsResponse,
  describeModelsNetworkError,
  FETCH_MODELS_TIMEOUT_MS,
  isModelsTimeoutError,
  NEXT_MODELS_CANDIDATE,
  redactApiKey,
  sanitizeModelsHeaders,
  sensitiveModelsHeaderValues,
  type FetchProviderModelsInput,
  type FetchProviderModelsResult,
} from '@moonshot-ai/kimi-code-product/provider-models';
import { isDaemonApiError, isDaemonTimeoutError } from '../api/errors';

export {
  buildModelsRequestHeaders,
  buildModelsUrlCandidates,
  FETCH_MODELS_MAX_BODY_BYTES,
  FETCH_MODELS_TIMEOUT_MS,
  parseModelsResponseBody,
  type FetchedProviderModel,
  type FetchModelsErrorKind,
  type FetchProviderModelsInput,
  type FetchProviderModelsResult,
} from '@moonshot-ai/kimi-code-product/provider-models';

export type ModelsFetchImpl = (req: {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
}) => Promise<{ status: number; body: string }>;

export interface ProviderModelsDaemonApi {
  fetchProviderModels(input: FetchProviderModelsInput): Promise<FetchProviderModelsResult>;
}

interface ProviderModelsFetchBridge {
  fetchProviderModels: (req: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
  }) => Promise<
    { ok: true; status: number; body: string } | { ok: false; kind: 'timeout' | 'network' } | null
  >;
}

function desktopBridgeImpl(): ModelsFetchImpl | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = (window as { kimiDesktop?: ProviderModelsFetchBridge }).kimiDesktop;
  if (typeof bridge?.fetchProviderModels !== 'function') return undefined;
  const fetchProviderModels = bridge.fetchProviderModels.bind(bridge);
  return async (req) => {
    const res = await fetchProviderModels(req);
    if (res !== null && res.ok) return { status: res.status, body: res.body };
    if (res !== null && res.kind === 'timeout') {
      throw new DOMException('desktop bridge fetch timed out', 'TimeoutError');
    }
    throw new Error('desktop bridge fetch failed');
  };
}

function isDaemonRequestRejection(code: number | undefined): boolean {
  return code === 40001 || code === 40003 || code === 40412;
}

export function createWebModelsFetchImpl(
  daemon: ProviderModelsDaemonApi,
): (input: FetchProviderModelsInput) => Promise<FetchProviderModelsResult> {
  return async (input) => {
    const apiKey = input.apiKey?.trim() ?? '';
    const headerSecrets = sensitiveModelsHeaderValues(input.headers);
    try {
      return await daemon.fetchProviderModels({
        type: input.type,
        baseUrl: input.baseUrl,
        ...(apiKey !== '' ? { apiKey } : {}),
        ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
        ...(input.headers !== undefined ? { headers: input.headers } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
    } catch (err) {
      if (isDaemonTimeoutError(err) || isModelsTimeoutError(err)) {
        return {
          ok: false,
          kind: 'timeout',
          detail: describeModelsNetworkError(err, apiKey, headerSecrets),
        };
      }
      if (isDaemonApiError(err)) {
        const isHttpStatus = err.code !== undefined && err.code >= 100 && err.code < 600;
        return {
          ok: false,
          kind: isDaemonRequestRejection(err.code) ? 'notFound' : 'http',
          ...(isHttpStatus ? { status: err.code } : {}),
          detail: redactApiKey(err.message, apiKey, headerSecrets),
        };
      }
      return {
        ok: false,
        kind: 'network',
        detail: describeModelsNetworkError(err, apiKey, headerSecrets),
      };
    }
  };
}

export async function fetchProviderModels(
  input: FetchProviderModelsInput & {
    impl?: ModelsFetchImpl;
    api?: ProviderModelsDaemonApi;
  },
): Promise<FetchProviderModelsResult> {
  const impl = input.impl ?? desktopBridgeImpl();
  if (impl === undefined) {
    if (input.api !== undefined) return createWebModelsFetchImpl(input.api)(input);
    return {
      ok: false,
      kind: 'network',
      detail: 'Fetching provider models requires a server connection',
    };
  }

  const apiKey = input.apiKey ?? '';
  const candidates = buildModelsUrlCandidates(input.baseUrl, input.type);
  if (candidates.length === 0) return { ok: false, kind: 'notFound' };
  const headers = {
    ...sanitizeModelsHeaders(input.headers),
    ...buildModelsRequestHeaders(input.type, apiKey),
  };
  const headerSecrets = sensitiveModelsHeaderValues(headers);
  const timeoutMs = input.timeoutMs ?? FETCH_MODELS_TIMEOUT_MS;

  for (const url of candidates) {
    let res: { status: number; body: string };
    try {
      res = await impl({ url, headers, timeoutMs });
    } catch (err) {
      return {
        ok: false,
        kind: isModelsTimeoutError(err) ? 'timeout' : 'network',
        detail: describeModelsNetworkError(err, apiKey, headerSecrets),
      };
    }
    const result = classifyModelsResponse(res.status, res.body, apiKey, headerSecrets);
    if (result !== NEXT_MODELS_CANDIDATE) return result;
  }
  return { ok: false, kind: 'notFound' };
}
