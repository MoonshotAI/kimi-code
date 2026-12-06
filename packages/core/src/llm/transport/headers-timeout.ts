import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import { rootCertificates } from "node:tls";
import { Agent, EnvHttpProxyAgent, type Dispatcher } from "undici";

import { log } from "#/utils/log";

export const LLM_HEADERS_TIMEOUT_ENV = "KIMI_CODE_LLM_HEADERS_TIMEOUT_MS";

const MAX_HEADERS_TIMEOUT_MS = 2 ** 31 - 1;

type Env = Readonly<Record<string, string | undefined>>;

export function resolveLlmHeadersTimeoutMs(
  env: Env = process.env,
): number | undefined {
  const raw = env[LLM_HEADERS_TIMEOUT_ENV];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (
    !Number.isInteger(value) ||
    value <= 0 ||
    value > MAX_HEADERS_TIMEOUT_MS
  ) {
    throw new Error(
      `${LLM_HEADERS_TIMEOUT_ENV} must be a positive integer no greater than ${MAX_HEADERS_TIMEOUT_MS}, got ${JSON.stringify(raw)}.`,
    );
  }
  return value;
}

const SOCKS_SCHEMES = new Set([
  "socks",
  "socks4",
  "socks4a",
  "socks5",
  "socks5h",
]);
const LOOPBACK_NO_PROXY = ["localhost", "127.0.0.1", "::1", "[::1]"] as const;

function schemeOf(value: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
}

function firstNonBlank(env: Env, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

function httpSchemeValue(value: string | undefined): string | undefined {
  return value !== undefined && !SOCKS_SCHEMES.has(schemeOf(value) ?? "")
    ? value
    : undefined;
}

function resolveHttpProxyUrls(
  env: Env,
): { httpProxy?: string; httpsProxy?: string } | undefined {
  const allProxy = httpSchemeValue(
    firstNonBlank(env, ["all_proxy", "ALL_PROXY"]),
  );
  const httpProxy =
    httpSchemeValue(firstNonBlank(env, ["http_proxy", "HTTP_PROXY"])) ??
    allProxy;
  const httpsProxy =
    httpSchemeValue(firstNonBlank(env, ["https_proxy", "HTTPS_PROXY"])) ??
    allProxy;
  if (httpProxy === undefined && httpsProxy === undefined) return undefined;
  return { httpProxy, httpsProxy };
}

function hasSocksProxy(env: Env): boolean {
  return [
    firstNonBlank(env, ["all_proxy", "ALL_PROXY"]),
    firstNonBlank(env, ["https_proxy", "HTTPS_PROXY"]),
    firstNonBlank(env, ["http_proxy", "HTTP_PROXY"]),
  ].some(
    (value) => value !== undefined && SOCKS_SCHEMES.has(schemeOf(value) ?? ""),
  );
}

function resolveNoProxy(env: Env): string {
  const raw =
    [env["no_proxy"], env["NO_PROXY"]].find(
      (value) => (value?.trim() ?? "").length > 0,
    ) ?? "";
  const hosts = raw
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  if (hosts.includes("*")) return "*";
  for (const loopback of LOOPBACK_NO_PROXY) {
    if (!hosts.includes(loopback)) hosts.push(loopback);
  }
  return hosts.join(",");
}

let warnedSocksProxy = false;
let warnedInvalidProxy = false;
let cached:
  | { readonly key: string; readonly dispatcher: Dispatcher | undefined }
  | undefined;

const TLS_CERTIFICATE_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export interface LlmTransportOptions {
  readonly caCert?: string;
}

export function resolveCaCertPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolvePath(homedir(), trimmed.slice(2));
  }
  return resolvePath(trimmed);
}

export function loadCaBundle(caCert: string): {
  resolvedPath: string;
  pem: string;
  ca: string[];
} {
  const resolvedPath = resolveCaCertPath(caCert);
  let pem: string;
  try {
    pem = readFileSync(resolvedPath, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to read CA certificate file "${resolvedPath}": ${reason}`,
      {
        cause: error,
      },
    );
  }
  if (pem.trim() === "") {
    throw new Error(`CA certificate file "${resolvedPath}" is empty.`);
  }
  return { resolvedPath, pem, ca: [...rootCertificates, pem] };
}

export function findTlsCertificateError(
  error: unknown,
): { code: string; message?: string } | undefined {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 6 && current !== null && typeof current === "object";
    depth += 1
  ) {
    const record = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (
      typeof record.code === "string" &&
      (TLS_CERTIFICATE_ERROR_CODES.has(record.code) ||
        record.code.startsWith("ERR_OSSL_X509"))
    ) {
      return {
        code: record.code,
        message:
          typeof record.message === "string" && record.message !== ""
            ? record.message
            : undefined,
      };
    }
    if (typeof record.message === "string") {
      const match = /(ERR_CERT_[A-Z0-9_]+|CERT_[A-Z0-9_]+)/.exec(
        record.message,
      );
      if (match?.[1] !== undefined) {
        return { code: match[1], message: record.message };
      }
    }
    current = record.cause;
  }
  return undefined;
}

function enrichTlsFetchError(error: unknown): unknown {
  const tls = findTlsCertificateError(error);
  if (tls === undefined) return error;
  const detail =
    tls.message !== undefined && !tls.message.includes(tls.code)
      ? `: ${tls.message}`
      : "";
  return new TypeError(
    `TLS certificate verification failed (${tls.code}${detail}). Configure ca_cert for this provider or set NODE_EXTRA_CA_CERTS.`,
    { cause: error },
  );
}

export function createLlmHeadersTimeoutFetch(
  env: Env = process.env,
  options?: LlmTransportOptions,
): typeof fetch {
  const timeoutMs = resolveLlmHeadersTimeoutMs(env);
  const caCert = options?.caCert?.trim();
  const normalizedCaCert =
    caCert !== undefined && caCert !== "" ? caCert : undefined;
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const dispatcher =
      timeoutMs === undefined && normalizedCaCert === undefined
        ? undefined
        : getLlmHeadersTimeoutDispatcher(timeoutMs, env, normalizedCaCert);
    try {
      return dispatcher === undefined
        ? await fetch(input, init)
        : await fetch(input, { ...init, dispatcher } as unknown as Parameters<
            typeof fetch
          >[1]);
    } catch (error) {
      throw enrichTlsFetchError(error);
    }
  }) as typeof fetch;
}

export function getLlmHeadersTimeoutDispatcher(
  timeoutMs: number | undefined,
  env: Env = process.env,
  caCert?: string,
): Dispatcher | undefined {
  const trimmedCaCert = caCert?.trim();
  const caBundle =
    trimmedCaCert !== undefined && trimmedCaCert !== ""
      ? loadCaBundle(trimmedCaCert)
      : undefined;
  const key = JSON.stringify([
    timeoutMs ?? null,
    caBundle?.resolvedPath ?? null,
    caBundle?.pem ?? null,
    env["http_proxy"],
    env["HTTP_PROXY"],
    env["https_proxy"],
    env["HTTPS_PROXY"],
    env["all_proxy"],
    env["ALL_PROXY"],
    env["no_proxy"],
    env["NO_PROXY"],
  ]);
  if (cached?.key === key) return cached.dispatcher;
  let dispatcher: Dispatcher | undefined;
  const httpProxyUrls = resolveHttpProxyUrls(env);
  const tlsOptions = caBundle !== undefined ? { ca: caBundle.ca } : undefined;
  if (httpProxyUrls !== undefined) {
    try {
      dispatcher = new EnvHttpProxyAgent({
        httpProxy: httpProxyUrls.httpProxy ?? "",
        httpsProxy: httpProxyUrls.httpsProxy ?? "",
        noProxy: resolveNoProxy(env),
        ...(timeoutMs !== undefined ? { headersTimeout: timeoutMs } : {}),
        ...(tlsOptions !== undefined
          ? { requestTls: tlsOptions, proxyTls: tlsOptions }
          : {}),
      });
    } catch (error) {
      if (!warnedInvalidProxy) {
        warnedInvalidProxy = true;
        const reason = error instanceof Error ? error.message : String(error);
        log.warn(
          { env: LLM_HEADERS_TIMEOUT_ENV, reason },
          "ignoring invalid proxy configuration; requests keep the default headers timeout",
        );
      }
      dispatcher =
        caBundle !== undefined
          ? new Agent({
              ...(timeoutMs !== undefined ? { headersTimeout: timeoutMs } : {}),
              connect: tlsOptions,
            })
          : undefined;
    }
  } else if (hasSocksProxy(env)) {
    if (!warnedSocksProxy) {
      warnedSocksProxy = true;
      log.warn(
        { env: LLM_HEADERS_TIMEOUT_ENV },
        "SOCKS proxies do not support the headers timeout; requests keep the default headers timeout",
      );
    }
    dispatcher =
      caBundle !== undefined
        ? new Agent({
            ...(timeoutMs !== undefined ? { headersTimeout: timeoutMs } : {}),
            connect: tlsOptions,
          })
        : undefined;
  } else {
    dispatcher = new Agent({
      ...(timeoutMs !== undefined ? { headersTimeout: timeoutMs } : {}),
      ...(tlsOptions !== undefined ? { connect: tlsOptions } : {}),
    });
  }
  cached = { key, dispatcher };
  return dispatcher;
}
