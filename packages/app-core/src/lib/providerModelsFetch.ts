export interface FetchedProviderModel {
  id: string;
  ownedBy?: string;
}

export type FetchModelsErrorKind =
  "auth" | "notFound" | "network" | "timeout" | "parse" | "http";

export type FetchProviderModelsResult =
  | { ok: true; models: FetchedProviderModel[] }
  | { ok: false; kind: FetchModelsErrorKind; status?: number; detail?: string };

export type ModelsFetchImpl = (req: {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  caCert?: string;
}) => Promise<{ status: number; body: string }>;

export const FETCH_MODELS_TIMEOUT_MS = 15000;

const KNOWN_COMPAT_SUFFIXES = [
  "/api/claudecode",
  "/api/anthropic",
  "/apps/anthropic",
  "/api/coding",
  "/claudecode",
  "/anthropic",
  "/step_plan",
  "/coding",
  "/claude",
] as const;

function endsWithVersionSegment(url: string): boolean {
  const last = url.slice(url.lastIndexOf("/") + 1);
  return /^v\d+$/.test(last);
}

function stripCompatSuffix(baseUrl: string): string | null {
  for (const suffix of KNOWN_COMPAT_SUFFIXES) {
    if (baseUrl.endsWith(suffix))
      return baseUrl.slice(0, baseUrl.length - suffix.length);
  }
  return null;
}

export function buildModelsUrlCandidates(
  baseUrl: string,
  type: string,
): string[] {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed === "" || type === "vertexai") return [];
  if (type === "google-genai") return [`${trimmed}/v1beta/models`];

  const candidates: string[] = [];
  if (endsWithVersionSegment(trimmed)) {
    candidates.push(`${trimmed}/models`);
    if (!trimmed.endsWith("/v1")) candidates.push(`${trimmed}/v1/models`);
  } else {
    candidates.push(`${trimmed}/v1/models`);
  }

  const stripped = stripCompatSuffix(trimmed);
  if (stripped !== null) {
    const root = stripped.replace(/\/+$/, "");
    if (root !== "" && root.includes("://")) {
      candidates.push(`${root}/v1/models`);
      candidates.push(`${root}/models`);
    }
  }

  return [...new Set(candidates)];
}

export function buildModelsRequestHeaders(
  type: string,
  apiKey: string,
): Record<string, string> {
  const key = apiKey.trim();
  if (type === "anthropic") {
    return {
      ...(key === "" ? {} : { "x-api-key": key }),
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    };
  }
  if (type === "google-genai") {
    return key === "" ? {} : { "x-goog-api-key": key };
  }
  return key === "" ? {} : { authorization: `Bearer ${key}` };
}

function modelIdFromEntry(
  entry: unknown,
): { id: string; ownedBy?: string } | null {
  if (entry === null || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const raw = record["slug"] ?? record["id"] ?? record["name"];
  if (typeof raw !== "string") return null;
  const stripped = raw.startsWith("models/")
    ? raw.slice("models/".length)
    : raw;
  const id = stripped.trim();
  if (id === "") return null;
  const ownedBy = record["owned_by"];
  return ownedBy === undefined
    ? { id }
    : { id, ...(typeof ownedBy === "string" ? { ownedBy } : {}) };
}

export function parseModelsResponseBody(
  body: string,
): FetchedProviderModel[] | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (json === null || typeof json !== "object") return null;
  const record = json as Record<string, unknown>;
  const entries = Array.isArray(record["data"])
    ? record["data"]
    : Array.isArray(record["models"])
      ? record["models"]
      : null;
  if (entries === null) return null;
  const models: FetchedProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parsed = modelIdFromEntry(entry);
    if (parsed === null || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    models.push(parsed);
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

export type ProviderModelsBridgeResponse =
  | { ok: true; status: number; body: string }
  | { ok: false; kind: "timeout" | "network"; detail?: string }
  | null;

export interface DaemonModelsFetchClient {
  fetchProviderModels?: (req: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    caCert?: string;
  }) => Promise<ProviderModelsBridgeResponse>;
}

interface ProviderModelsFetchBridge {
  fetchProviderModels: (req: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    caCert?: string;
  }) => Promise<ProviderModelsBridgeResponse>;
}

function unwrapFetchResponse(
  res: ProviderModelsBridgeResponse,
  sourceLabel: string,
): { status: number; body: string } {
  if (res !== null && res.ok) return { status: res.status, body: res.body };
  if (res !== null && res.kind === "timeout") {
    throw new DOMException(
      res.detail ?? `${sourceLabel} fetch timed out`,
      "TimeoutError",
    );
  }
  throw new Error(res?.detail ?? `${sourceLabel} fetch failed`);
}

function desktopBridgeImpl(): ModelsFetchImpl | undefined {
  if (typeof window === "undefined") return undefined;
  const bridge = (window as { kimiDesktop?: ProviderModelsFetchBridge })
    .kimiDesktop;
  if (typeof bridge?.fetchProviderModels !== "function") return undefined;
  const fetchProviderModels = bridge.fetchProviderModels.bind(bridge);
  return async (req) =>
    unwrapFetchResponse(await fetchProviderModels(req), "desktop bridge");
}

export function createDaemonModelsFetchImpl(
  daemonApi: DaemonModelsFetchClient,
): ModelsFetchImpl | undefined {
  const fn = daemonApi.fetchProviderModels;
  if (typeof fn !== "function") return undefined;
  const bound = fn.bind(daemonApi);
  return async (req) => unwrapFetchResponse(await bound(req), "daemon");
}

export function createWebModelsFetchImpl(): ModelsFetchImpl {
  return async ({ url, headers, timeoutMs, caCert }) => {
    if (caCert !== undefined && caCert.trim() !== "") {
      throw new Error(
        "Custom CA certificate (ca_cert) cannot be applied by browser fetch directly.",
      );
    }
    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, body: await res.text() };
  };
}

export function defaultModelsFetchImpl(
  daemonApi?: DaemonModelsFetchClient,
): ModelsFetchImpl {
  return (
    desktopBridgeImpl() ??
    (daemonApi !== undefined
      ? createDaemonModelsFetchImpl(daemonApi)
      : undefined) ??
    createWebModelsFetchImpl()
  );
}

function isTimeoutError(err: unknown): boolean {
  if (err === null || typeof err !== "object" || !("name" in err)) return false;
  const name = (err as { name: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

export async function fetchProviderModels(input: {
  type: string;
  baseUrl: string;
  apiKey: string;
  caCert?: string;
  impl?: ModelsFetchImpl;
  timeoutMs?: number;
}): Promise<FetchProviderModelsResult> {
  const candidates = buildModelsUrlCandidates(input.baseUrl, input.type);
  if (candidates.length === 0) return { ok: false, kind: "notFound" };
  const headers = buildModelsRequestHeaders(input.type, input.apiKey);
  const impl = input.impl ?? defaultModelsFetchImpl();
  const timeoutMs = input.timeoutMs ?? FETCH_MODELS_TIMEOUT_MS;
  const trimmedCaCert = input.caCert?.trim();
  const caCert =
    trimmedCaCert !== undefined && trimmedCaCert !== ""
      ? trimmedCaCert
      : undefined;

  for (const url of candidates) {
    let res: { status: number; body: string };
    try {
      res = await impl(
        caCert !== undefined
          ? { url, headers, timeoutMs, caCert }
          : { url, headers, timeoutMs },
      );
    } catch (err) {
      return {
        ok: false,
        kind: isTimeoutError(err) ? "timeout" : "network",
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, kind: "auth", status: res.status };
    }
    if (res.status === 404 || res.status === 405) continue;
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        kind: "http",
        status: res.status,
        detail: res.body.slice(0, 512),
      };
    }
    const models = parseModelsResponseBody(res.body);
    if (models === null) return { ok: false, kind: "parse" };
    return { ok: true, models };
  }
  return { ok: false, kind: "notFound" };
}
