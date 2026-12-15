import { net, session } from "electron";
import {
  createLlmHeadersTimeoutFetch,
  findTlsCertificateError,
} from "@moonshot-ai/agent-core-v2/features/providerCatalog/transport";

export interface ProviderModelsFetchRequest {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  caCert?: string;
}

export type ProviderModelsFetchResult =
  | { ok: true; status: number; body: string }
  | { ok: false; kind: "timeout" | "network"; detail?: string };

const MAX_TIMEOUT_MS = 30_000;
const MAX_HEADERS = 64;
const MAX_HEADER_NAME_LENGTH = 256;
const MAX_HEADER_VALUE_LENGTH = 16_384;
const MAX_BODY_LENGTH = 1_048_576;
const MAX_CA_CERT_PATH_LENGTH = 4_096;

export function asProviderModelsFetchRequest(
  value: unknown,
): ProviderModelsFetchRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const raw = value as Record<string, unknown>;
  const url = raw["url"];
  if (typeof url !== "string" || url === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const headers: Record<string, string> = {};
  const rawHeaders = raw["headers"];
  if (rawHeaders !== undefined) {
    if (
      rawHeaders === null ||
      typeof rawHeaders !== "object" ||
      Array.isArray(rawHeaders)
    ) {
      return null;
    }
    const entries = Object.entries(rawHeaders as Record<string, unknown>);
    if (entries.length > MAX_HEADERS) return null;
    for (const [name, headerValue] of entries) {
      if (
        typeof headerValue !== "string" ||
        name.length > MAX_HEADER_NAME_LENGTH ||
        headerValue.length > MAX_HEADER_VALUE_LENGTH
      ) {
        return null;
      }
      headers[name] = headerValue;
    }
  }
  const rawTimeout = raw["timeoutMs"];
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
      ? Math.min(Math.max(Math.floor(rawTimeout), 1), MAX_TIMEOUT_MS)
      : MAX_TIMEOUT_MS;
  const rawCaCert = raw["caCert"];
  if (rawCaCert !== undefined && typeof rawCaCert !== "string") return null;
  const trimmedCaCert = typeof rawCaCert === "string" ? rawCaCert.trim() : "";
  if (trimmedCaCert.length > MAX_CA_CERT_PATH_LENGTH) return null;
  return {
    url: parsed.toString(),
    headers,
    timeoutMs,
    ...(trimmedCaCert !== "" ? { caCert: trimmedCaCert } : {}),
  };
}

function firstHttpProxyFromPac(
  pacResult: string | undefined,
): string | undefined {
  if (pacResult === undefined || pacResult.trim() === "") return undefined;
  for (const directive of pacResult.split(";")) {
    const trimmed = directive.trim();
    const match = /^(PROXY|HTTP|HTTPS)\s+([^\s;]+)$/i.exec(trimmed);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const scheme = match[1].toUpperCase() === "HTTPS" ? "https" : "http";
    return `${scheme}://${match[2]}`;
  }
  return undefined;
}

function isTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  );
}

function formatTlsErrorDetail(err: unknown): string | undefined {
  const tls = findTlsCertificateError(err);
  if (tls === undefined) return undefined;
  return `TLS certificate verification failed (${tls.code}). Configure CA Certificate Path or NODE_EXTRA_CA_CERTS.`;
}

async function fetchWithCustomCa(
  request: ProviderModelsFetchRequest,
  caCertPath: string,
): Promise<{ status: number; body: string }> {
  const env: Record<string, string | undefined> = { ...process.env };
  const pacProxy = firstHttpProxyFromPac(
    await session?.defaultSession?.resolveProxy?.(request.url),
  );
  if (pacProxy !== undefined) {
    env["HTTP_PROXY"] ??= pacProxy;
    env["HTTPS_PROXY"] ??= pacProxy;
    env["http_proxy"] ??= pacProxy;
    env["https_proxy"] ??= pacProxy;
  }
  const caFetch = createLlmHeadersTimeoutFetch(env, { caCert: caCertPath });
  const response = await caFetch(request.url, {
    method: "GET",
    headers: request.headers,
    signal: AbortSignal.timeout(request.timeoutMs),
  });
  const body = (await response.text()).slice(0, MAX_BODY_LENGTH);
  return { status: response.status, body };
}

export async function fetchProviderModelsViaNet(
  request: ProviderModelsFetchRequest,
): Promise<ProviderModelsFetchResult> {
  try {
    if (request.caCert !== undefined && request.caCert !== "") {
      const res = await fetchWithCustomCa(request, request.caCert);
      return { ok: true, status: res.status, body: res.body };
    }
    const response = await net.fetch(request.url, {
      method: "GET",
      headers: request.headers,
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    const body = (await response.text()).slice(0, MAX_BODY_LENGTH);
    return { ok: true, status: response.status, body };
  } catch (err) {
    if (isTimeoutError(err)) return { ok: false, kind: "timeout" };
    const tlsDetail = formatTlsErrorDetail(err);
    if (tlsDetail !== undefined)
      return { ok: false, kind: "network", detail: tlsDetail };
    if (
      request.caCert !== undefined &&
      request.caCert !== "" &&
      err instanceof Error
    ) {
      return { ok: false, kind: "network", detail: err.message };
    }
    return { ok: false, kind: "network" };
  }
}
