import {
  findTlsCertificateError,
  getLlmHeadersTimeoutDispatcher,
} from '@moonshot-ai/core/llm/transport/headers-timeout';
import { parseKimiCodeCustomHeaders } from '@moonshot-ai/kimi-code-account';
import {
  buildModelsRequestHeaders,
  buildModelsUrlCandidates,
  classifyModelsResponse,
  describeModelsNetworkError,
  FETCH_MODELS_MAX_BODY_BYTES,
  FETCH_MODELS_MAX_TIMEOUT_MS,
  FETCH_MODELS_TIMEOUT_MS,
  isModelsTimeoutError,
  NEXT_MODELS_CANDIDATE,
  sanitizeModelsHeaders,
  sensitiveModelsHeaderValues,
  withoutCredentialHeaders,
  type FetchProviderModelsResult,
} from "@moonshot-ai/kimi-code-product/provider-models";

type LlmDispatcher = ReturnType<typeof getLlmHeadersTimeoutDispatcher>;

type BodyReadResult =
  | { done: true; value?: Uint8Array<ArrayBuffer> }
  | { done: false; value: Uint8Array<ArrayBuffer> };

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ERROR_BODY_LIMIT_BYTES = 64 * 1024;

type Env = Readonly<Record<string, string | undefined>>;

export class InvalidModelsBaseUrlError extends Error {}

class ModelsBodyTooLargeError extends Error {}

export interface FetchCustomProviderModelsOptions {
  type: string;
  baseUrl: string;
  apiKey?: string;
  caCert?: string;
  headers?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  env?: Env;
  fetchImpl?: typeof fetch;
}

export function parseModelsHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new InvalidModelsBaseUrlError(
      "base_url must be a valid absolute http(s) URL",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InvalidModelsBaseUrlError("base_url must use http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new InvalidModelsBaseUrlError(
      "base_url must not contain embedded credentials",
    );
  }
  return parsed;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ModelsBodyTooLargeError();
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const result: BodyReadResult = await reader.read();
      if (result.done) break;
      const value = result.value;
      size += value.byteLength;
      if (size > maxBytes) throw new ModelsBodyTooLargeError();
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function requestCandidate(
  initialUrl: string,
  baseHeaders: Record<string, string>,
  signal: AbortSignal,
  dispatcher: LlmDispatcher,
  doFetch: typeof fetch,
  apiKey: string,
  headerSecrets: readonly string[],
): Promise<FetchProviderModelsResult | typeof NEXT_MODELS_CANDIDATE> {
  let current = parseModelsHttpUrl(initialUrl);
  let headers = baseHeaders;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const init = {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
      ...(dispatcher !== undefined ? { dispatcher } : {}),
    } as unknown as Parameters<typeof fetch>[1];
    const response = await doFetch(current.toString(), init);
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (location === null) {
        return {
          ok: false,
          kind: "http",
          status: response.status,
          detail: "Redirect response is missing a Location header",
        };
      }
      if (redirects === MAX_REDIRECTS) {
        return {
          ok: false,
          kind: "http",
          status: response.status,
          detail: `Too many redirects (more than ${MAX_REDIRECTS})`,
        };
      }
      let next: URL;
      try {
        next = parseModelsHttpUrl(new URL(location, current).toString());
      } catch {
        return {
          ok: false,
          kind: "network",
          detail: "Upstream redirected to an invalid or non-http(s) URL",
        };
      }
      if (next.origin !== current.origin)
        headers = withoutCredentialHeaders(headers);
      current = next;
      continue;
    }
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel().catch(() => {});
      return NEXT_MODELS_CANDIDATE;
    }
    const isSuccess = response.status >= 200 && response.status < 300;
    const maxBodyBytes = isSuccess
      ? FETCH_MODELS_MAX_BODY_BYTES
      : ERROR_BODY_LIMIT_BYTES;
    try {
      const body = await readBodyWithLimit(response, maxBodyBytes);
      return classifyModelsResponse(
        response.status,
        body,
        apiKey,
        headerSecrets,
      );
    } catch (error) {
      if (error instanceof ModelsBodyTooLargeError) {
        return {
          ok: false,
          kind: "tooLarge",
          status: response.status,
          detail: `Model list response exceeded the ${maxBodyBytes} byte limit`,
        };
      }
      throw error;
    }
  }
  return {
    ok: false,
    kind: "http",
    detail: `Too many redirects (more than ${MAX_REDIRECTS})`,
  };
}

export async function fetchCustomProviderModels(
  options: FetchCustomProviderModelsOptions,
): Promise<FetchProviderModelsResult> {
  const env = options.env ?? process.env;
  const apiKey = options.apiKey?.trim() ?? "";
  const candidates = buildModelsUrlCandidates(options.baseUrl, options.type);
  if (candidates.length === 0) {
    return {
      ok: false,
      kind: "notFound",
      detail:
        options.type === "vertexai"
          ? "Vertex AI does not support fetching model lists"
          : "No model list URL could be derived from base_url",
    };
  }
  for (const candidate of candidates) parseModelsHttpUrl(candidate);

  const timeoutMs = Math.min(
    Math.max(Math.floor(options.timeoutMs ?? FETCH_MODELS_TIMEOUT_MS), 1),
    FETCH_MODELS_MAX_TIMEOUT_MS,
  );
  const headers: Record<string, string> = {
    accept: "application/json",
    ...sanitizeModelsHeaders(parseKimiCodeCustomHeaders(env)),
    ...sanitizeModelsHeaders(options.headers),
    ...buildModelsRequestHeaders(options.type, apiKey),
  };
  const headerSecrets = sensitiveModelsHeaderValues(headers);
  const trimmedCaCert = options.caCert?.trim();
  const caCert =
    trimmedCaCert !== undefined && trimmedCaCert !== ""
      ? trimmedCaCert
      : undefined;
  let dispatcher: LlmDispatcher;
  try {
    dispatcher = getLlmHeadersTimeoutDispatcher(timeoutMs, env, caCert);
  } catch (error) {
    return {
      ok: false,
      kind: "network",
      detail: describeModelsNetworkError(error, apiKey, headerSecrets),
    };
  }
  const doFetch = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(timeoutMs);

  for (const candidate of candidates) {
    let result: FetchProviderModelsResult | typeof NEXT_MODELS_CANDIDATE;
    try {
      result = await requestCandidate(
        candidate,
        headers,
        signal,
        dispatcher,
        doFetch,
        apiKey,
        headerSecrets,
      );
    } catch (error) {
      if (isModelsTimeoutError(error)) {
        return {
          ok: false,
          kind: "timeout",
          detail: `Request timed out after ${timeoutMs}ms`,
        };
      }
      const tls = findTlsCertificateError(error);
      if (tls !== undefined) {
        return {
          ok: false,
          kind: "network",
          detail: `TLS certificate verification failed (${tls.code}). Configure CA Certificate Path or NODE_EXTRA_CA_CERTS.`,
        };
      }
      return {
        ok: false,
        kind: "network",
        detail: describeModelsNetworkError(error, apiKey, headerSecrets),
      };
    }
    if (result !== NEXT_MODELS_CANDIDATE) return result;
  }
  return {
    ok: false,
    kind: "notFound",
    status: 404,
    detail: `No model list endpoint found (tried ${candidates.join(", ")})`,
  };
}
