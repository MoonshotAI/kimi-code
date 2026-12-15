import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonApiError, DaemonNetworkError } from "../src/api/errors";
import {
  buildModelsRequestHeaders,
  buildModelsUrlCandidates,
  createWebModelsFetchImpl,
  fetchProviderModels,
  parseModelsResponseBody,
  type ModelsFetchImpl,
} from "../src/lib/providerModelsFetch";

function implReturning(responses: { status: number; body: string }[]): {
  impl: ModelsFetchImpl;
  urls: string[];
} {
  const urls: string[] = [];
  const queue = [...responses];
  return {
    urls,
    impl: async ({ url }) => {
      urls.push(url);
      const next = queue.shift();
      if (next === undefined) throw new Error("unexpected request");
      return next;
    },
  };
}

describe("buildModelsUrlCandidates", () => {
  it("appends /v1/models to a plain root", () => {
    expect(
      buildModelsUrlCandidates("https://api.siliconflow.cn", "openai"),
    ).toEqual(["https://api.siliconflow.cn/v1/models"]);
  });

  it("trims trailing slashes", () => {
    expect(
      buildModelsUrlCandidates("https://api.example.com/", "openai"),
    ).toEqual(["https://api.example.com/v1/models"]);
  });

  it("appends only /models when base already ends with /v1", () => {
    expect(
      buildModelsUrlCandidates("https://api.openai.com/v1", "openai"),
    ).toEqual(["https://api.openai.com/v1/models"]);
  });

  it("keeps non-v1 version segments and falls back to /v1/models", () => {
    expect(
      buildModelsUrlCandidates(
        "https://open.bigmodel.cn/api/coding/paas/v4",
        "openai",
      ),
    ).toEqual([
      "https://open.bigmodel.cn/api/coding/paas/v4/models",
      "https://open.bigmodel.cn/api/coding/paas/v4/v1/models",
    ]);
  });

  it("strips the /anthropic compat suffix and tries the API root", () => {
    expect(
      buildModelsUrlCandidates(
        "https://api.deepseek.com/anthropic",
        "anthropic",
      ),
    ).toEqual([
      "https://api.deepseek.com/anthropic/v1/models",
      "https://api.deepseek.com/v1/models",
      "https://api.deepseek.com/models",
    ]);
  });

  it("prefers the longest matching suffix", () => {
    expect(
      buildModelsUrlCandidates("https://api.z.ai/api/anthropic", "anthropic"),
    ).toEqual([
      "https://api.z.ai/api/anthropic/v1/models",
      "https://api.z.ai/v1/models",
      "https://api.z.ai/models",
    ]);
  });

  it("strips other known compat suffixes", () => {
    expect(
      buildModelsUrlCandidates(
        "https://dashscope.aliyuncs.com/apps/anthropic",
        "anthropic",
      ),
    ).toEqual([
      "https://dashscope.aliyuncs.com/apps/anthropic/v1/models",
      "https://dashscope.aliyuncs.com/v1/models",
      "https://dashscope.aliyuncs.com/models",
    ]);
    expect(
      buildModelsUrlCandidates(
        "https://api.stepfun.com/step_plan",
        "anthropic",
      ),
    ).toEqual([
      "https://api.stepfun.com/step_plan/v1/models",
      "https://api.stepfun.com/v1/models",
      "https://api.stepfun.com/models",
    ]);
  });

  it("does not strip unrelated path segments", () => {
    expect(
      buildModelsUrlCandidates("https://openrouter.ai/api", "openai"),
    ).toEqual(["https://openrouter.ai/api/v1/models"]);
  });

  it("uses /v1beta/models for google-genai", () => {
    expect(
      buildModelsUrlCandidates(
        "https://generativelanguage.googleapis.com",
        "google-genai",
      ),
    ).toEqual(["https://generativelanguage.googleapis.com/v1beta/models"]);
  });

  it("returns no candidates for vertexai and empty base urls", () => {
    expect(buildModelsUrlCandidates("https://example.com", "vertexai")).toEqual(
      [],
    );
    expect(buildModelsUrlCandidates("  ", "openai")).toEqual([]);
  });

  it("deduplicates candidates", () => {
    expect(
      buildModelsUrlCandidates("https://host.example.com", "openai"),
    ).toHaveLength(1);
  });
});

describe("buildModelsRequestHeaders", () => {
  it("uses a bearer token for openai-family providers", () => {
    expect(buildModelsRequestHeaders("openai", "sk-test")).toEqual({
      authorization: "Bearer sk-test",
    });
    expect(buildModelsRequestHeaders("kimi", "sk-test")).toEqual({
      authorization: "Bearer sk-test",
    });
  });

  it("uses x-api-key and anthropic headers for anthropic providers", () => {
    expect(buildModelsRequestHeaders("anthropic", "sk-ant")).toEqual({
      "x-api-key": "sk-ant",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    });
  });

  it("uses x-goog-api-key for google-genai providers", () => {
    expect(buildModelsRequestHeaders("google-genai", "g-key")).toEqual({
      "x-goog-api-key": "g-key",
    });
  });

  it("omits auth headers when the api key is blank", () => {
    expect(buildModelsRequestHeaders("openai", "  ")).toEqual({});
    expect(buildModelsRequestHeaders("google-genai", "")).toEqual({});
    expect(buildModelsRequestHeaders("anthropic", "")).toEqual({
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    });
  });
});

describe("parseModelsResponseBody", () => {
  it("parses the OpenAI data format with owned_by", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [{ id: "gpt-4.1", owned_by: "openai" }, { id: "gpt-4.1-mini" }],
        }),
      ),
    ).toEqual([{ id: "gpt-4.1", ownedBy: "openai" }, { id: "gpt-4.1-mini" }]);
  });

  it("falls back to the models format with slug", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({ models: [{ slug: "glm-4.6" }, { id: "glm-4.5" }] }),
      ),
    ).toEqual([{ id: "glm-4.5" }, { id: "glm-4.6" }]);
  });

  it("strips the models/ prefix from google model names", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({ models: [{ name: "models/gemini-2.5-pro" }] }),
      ),
    ).toEqual([{ id: "gemini-2.5-pro" }]);
  });

  it("tolerates a foreign-shaped models field next to data", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({ data: [{ id: "gpt-4.1" }], models: "not-an-array" }),
      ),
    ).toEqual([{ id: "gpt-4.1" }]);
  });

  it("skips malformed entries and sorts by id", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [{ id: "b-model" }, { nope: 1 }, null, { id: "a-model" }],
        }),
      ),
    ).toEqual([{ id: "a-model" }, { id: "b-model" }]);
  });

  it("deduplicates repeated model ids keeping the first entry", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [
            { id: "m-1", owned_by: "first" },
            { id: "m-2" },
            { id: "m-1", owned_by: "second" },
            { id: "m-2" },
          ],
        }),
      ),
    ).toEqual([{ id: "m-1", ownedBy: "first" }, { id: "m-2" }]);
  });

  it("trims ids, drops empty names, and dedupes after normalization", () => {
    expect(
      parseModelsResponseBody(
        JSON.stringify({
          data: [
            { id: "  m-1  " },
            { name: "models/" },
            { id: "" },
            { id: "m-1" },
            { name: "models/  m-2 " },
          ],
        }),
      ),
    ).toEqual([{ id: "m-1" }, { id: "m-2" }]);
  });

  it("returns an empty list for a valid empty response", () => {
    expect(parseModelsResponseBody(JSON.stringify({ data: [] }))).toEqual([]);
  });

  it("returns null for unparseable or unrecognized bodies", () => {
    expect(parseModelsResponseBody("not json")).toBeNull();
    expect(
      parseModelsResponseBody(JSON.stringify({ object: "garbage" })),
    ).toBeNull();
    expect(parseModelsResponseBody(JSON.stringify(["array"]))).toBeNull();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchProviderModels", () => {
  const input = {
    type: "openai",
    baseUrl: "https://api.example.com",
    apiKey: "sk-test",
  };

  it("returns parsed models from the first successful candidate", async () => {
    const { impl, urls } = implReturning([
      { status: 200, body: JSON.stringify({ data: [{ id: "m-1" }] }) },
    ]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({ ok: true, models: [{ id: "m-1" }] });
    expect(urls).toEqual(["https://api.example.com/v1/models"]);
  });

  it("falls through to the next candidate only on 404/405", async () => {
    const { impl, urls } = implReturning([
      { status: 404, body: "not found" },
      { status: 200, body: JSON.stringify({ data: [{ id: "m-1" }] }) },
    ]);
    const result = await fetchProviderModels({
      ...input,
      baseUrl: "https://api.deepseek.com/anthropic",
      type: "anthropic",
      impl,
    });
    expect(result).toEqual({ ok: true, models: [{ id: "m-1" }] });
    expect(urls).toEqual([
      "https://api.deepseek.com/anthropic/v1/models",
      "https://api.deepseek.com/v1/models",
    ]);
  });

  it("reports not-found after all candidates are exhausted", async () => {
    const { impl } = implReturning([
      { status: 404, body: "" },
      { status: 405, body: "" },
      { status: 404, body: "" },
    ]);
    const result = await fetchProviderModels({
      ...input,
      baseUrl: "https://api.deepseek.com/anthropic",
      type: "anthropic",
      impl,
    });
    expect(result).toEqual({ ok: false, kind: "notFound" });
  });

  it("stops immediately on auth failures", async () => {
    const { impl, urls } = implReturning([
      { status: 401, body: "unauthorized" },
    ]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: "auth",
      status: 401,
      detail: "Upstream returned HTTP 401 (Unauthorized)",
    });
    expect(urls).toHaveLength(1);
  });

  it("reports other http errors with a truncated detail", async () => {
    const { impl } = implReturning([{ status: 500, body: "x".repeat(600) }]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: "http",
      status: 500,
      detail: "x".repeat(512),
    });
  });

  it("redacts the api key from http error bodies", async () => {
    const { impl } = implReturning([
      { status: 500, body: "invalid key sk-test" },
    ]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: "http",
      status: 500,
      detail: "invalid key [REDACTED]",
    });
  });

  it("redacts custom header secrets from http error bodies without mangling generic headers", async () => {
    const { impl } = implReturning([
      {
        status: 500,
        body: "upstream echoed cf-bridge-secret-value for application/json",
      },
    ]);
    const result = await fetchProviderModels({
      ...input,
      headers: {
        "CF-Access-Client-Secret": "cf-bridge-secret-value",
        accept: "application/json",
      },
      impl,
    });
    expect(result).toEqual({
      ok: false,
      kind: "http",
      status: 500,
      detail: "upstream echoed [REDACTED] for application/json",
    });
  });

  it("reports parse failures on unrecognized success bodies", async () => {
    const { impl } = implReturning([
      { status: 200, body: "<html>not found</html>" },
    ]);
    const result = await fetchProviderModels({ ...input, impl });
    expect(result).toEqual({
      ok: false,
      kind: "parse",
      detail: "Expected a JSON object with a data or models array",
    });
  });

  it("classifies thrown errors as network or timeout", async () => {
    const network = await fetchProviderModels({
      ...input,
      impl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(network).toEqual({
      ok: false,
      kind: "network",
      detail: "fetch failed",
    });

    const timeout = await fetchProviderModels({
      ...input,
      impl: async () => {
        throw new DOMException("signal timed out", "TimeoutError");
      },
    });
    expect(timeout).toEqual({
      ok: false,
      kind: "timeout",
      detail: "signal timed out",
    });
  });

  it("returns not-found when there are no candidates", async () => {
    const result = await fetchProviderModels({
      ...input,
      baseUrl: "",
      impl: async () => {
        throw new Error("should not be called");
      },
    });
    expect(result).toEqual({ ok: false, kind: "notFound" });
  });

  it("maps desktop bridge timeout results to the timeout kind", async () => {
    vi.stubGlobal("window", {
      kimiDesktop: {
        fetchProviderModels: async () => ({ ok: false, kind: "timeout" }),
      },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: "timeout",
      detail: "desktop bridge fetch timed out",
    });
  });

  it("maps desktop bridge network and null results to the network kind", async () => {
    vi.stubGlobal("window", {
      kimiDesktop: {
        fetchProviderModels: async () => ({ ok: false, kind: "network" }),
      },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: "network",
      detail: "desktop bridge fetch failed",
    });
  });

  it("returns parsed models through the desktop bridge", async () => {
    vi.stubGlobal("window", {
      kimiDesktop: {
        fetchProviderModels: async () => ({
          ok: true,
          status: 200,
          body: JSON.stringify({ data: [{ id: "m-1" }] }),
        }),
      },
    });
    const result = await fetchProviderModels(input);
    expect(result).toEqual({ ok: true, models: [{ id: "m-1" }] });
  });

  it("forwards caCert and surfaces desktop bridge error details", async () => {
    const bridgeSpy = vi.fn().mockResolvedValue({
      ok: false,
      kind: "network",
      detail:
        "TLS certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE).",
    });
    vi.stubGlobal("window", {
      kimiDesktop: { fetchProviderModels: bridgeSpy },
    });

    const result = await fetchProviderModels({
      ...input,
      caCert: " /etc/ssl/corp-ca.pem ",
    });
    expect(bridgeSpy).toHaveBeenCalledWith({
      url: "https://api.example.com/v1/models",
      headers: { authorization: "Bearer sk-test" },
      timeoutMs: 15000,
      caCert: "/etc/ssl/corp-ca.pem",
    });
    expect(result).toEqual({
      ok: false,
      kind: "network",
      detail:
        "TLS certificate verification failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE).",
    });
  });

  it("forwards trimmed caCert to daemon fetchProviderModels when kimiDesktop is absent", async () => {
    vi.stubGlobal("window", {});
    const fetchProviderModelsMock = vi.fn().mockResolvedValue({
      ok: true,
      models: [{ id: "corp-model" }],
    });

    const result = await fetchProviderModels({
      ...input,
      providerId: "custom-corp",
      caCert: " /etc/ssl/corp-ca.pem ",
      api: { fetchProviderModels: fetchProviderModelsMock },
    });
    expect(fetchProviderModelsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "custom-corp",
        type: "openai",
        baseUrl: "https://api.example.com",
        apiKey: "sk-test",
        caCert: "/etc/ssl/corp-ca.pem",
      }),
    );
    expect(result).toEqual({ ok: true, models: [{ id: "corp-model" }] });
  });

  it("returns network error when neither desktop bridge nor daemon api is present", async () => {
    vi.stubGlobal("window", {});

    const result = await fetchProviderModels({
      type: "openai",
      baseUrl: "https://api.example.com",
      apiKey: "sk-test",
    });
    expect(result).toEqual({
      ok: false,
      kind: "network",
      detail: "Fetching provider models requires a server connection",
    });
  });

  it("prefers the desktop bridge over the daemon api when both are present", async () => {
    const bridgeFetch = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      body: JSON.stringify({ data: [{ id: "desktop-model" }] }),
    }));
    vi.stubGlobal("window", {
      kimiDesktop: { fetchProviderModels: bridgeFetch },
    });
    const daemonFetch = vi.fn();

    const result = await fetchProviderModels({
      ...input,
      api: { fetchProviderModels: daemonFetch },
    });
    expect(result).toEqual({ ok: true, models: [{ id: "desktop-model" }] });
    expect(bridgeFetch).toHaveBeenCalledTimes(1);
    expect(daemonFetch).not.toHaveBeenCalled();
  });
});

describe("createWebModelsFetchImpl", () => {
  const input = {
    type: "openai",
    baseUrl: "http://127.0.0.1:11434",
    apiKey: "sk-web-secret",
    providerId: "local-llm",
    headers: { "X-Org": "acme" },
    timeoutMs: 12_000,
  };

  it("delegates to the daemon instead of fetching the provider origin from the browser", async () => {
    const browserFetch = vi.fn();
    vi.stubGlobal("fetch", browserFetch);
    vi.stubGlobal("window", {});
    const daemonFetch = vi.fn(async () => ({
      ok: true as const,
      models: [{ id: "example-pro" }],
    }));

    const result = await fetchProviderModels({
      ...input,
      api: { fetchProviderModels: daemonFetch },
    });

    expect(result).toEqual({ ok: true, models: [{ id: "example-pro" }] });
    expect(daemonFetch).toHaveBeenCalledWith({
      type: "openai",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: "sk-web-secret",
      providerId: "local-llm",
      headers: { "X-Org": "acme" },
      timeoutMs: 12_000,
    });
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it("omits blank api keys so the server can resolve stored provider credentials", async () => {
    vi.stubGlobal("window", {});
    const daemonFetch = vi.fn(async () => ({ ok: true as const, models: [] }));
    await createWebModelsFetchImpl({ fetchProviderModels: daemonFetch })({
      type: "anthropic",
      baseUrl: "https://api.example.com",
      apiKey: "   ",
      providerId: "saved",
    });
    expect(daemonFetch).toHaveBeenCalledWith({
      type: "anthropic",
      baseUrl: "https://api.example.com",
      providerId: "saved",
    });
  });

  it("passes through structured daemon errors unchanged", async () => {
    const tooLarge = {
      ok: false as const,
      kind: "tooLarge" as const,
      detail: "over 2 MiB",
    };
    const auth = {
      ok: false as const,
      kind: "auth" as const,
      status: 401,
      detail: "Upstream returned HTTP 401 (Unauthorized)",
    };
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockResolvedValueOnce(tooLarge)
        .mockResolvedValueOnce(auth),
    });
    expect(await webFetch(input)).toEqual(tooLarge);
    expect(await webFetch(input)).toEqual(auth);
  });

  it("maps daemon validation and missing-provider rejections to notFound with the server detail", async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi.fn().mockRejectedValue(
        new DaemonApiError({
          code: 40001,
          msg: "base_url must use http or https",
          requestId: "req_1",
        }),
      ),
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: "notFound",
      detail: "base_url must use http or https",
    });
  });

  it("maps daemon http errors without leaking the api key or envelope codes as http status", async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockRejectedValueOnce(
          new DaemonApiError({
            code: 502,
            msg: "Bad Gateway",
            requestId: "req_2",
          }),
        )
        .mockRejectedValueOnce(
          new DaemonApiError({
            code: 50001,
            msg: "proxy failed for sk-web-secret",
            requestId: "req_3",
          }),
        ),
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: "http",
      status: 502,
      detail: "Bad Gateway",
    });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: "http",
      detail: "proxy failed for [REDACTED]",
    });
  });

  it("maps daemon transport timeouts and network failures", async () => {
    const webFetch = createWebModelsFetchImpl({
      fetchProviderModels: vi
        .fn()
        .mockRejectedValueOnce(
          new DaemonNetworkError({
            message: "Network error calling POST /providers:fetch_models",
            cause: new DOMException("timed out", "TimeoutError"),
            method: "POST",
            path: "/providers:fetch_models",
            url: "http://daemon.local/api/v1/providers:fetch_models",
            requestId: "req_4",
            phase: "fetch",
            timeoutMs: 17_000,
          }),
        )
        .mockRejectedValueOnce(new Error("socket closed for sk-web-secret")),
    });
    expect(await webFetch(input)).toMatchObject({ ok: false, kind: "timeout" });
    expect(await webFetch(input)).toEqual({
      ok: false,
      kind: "network",
      detail: "socket closed for [REDACTED]",
    });
  });

  it("never falls back to raw browser fetch when neither bridge nor daemon is available", async () => {
    const browserFetch = vi.fn();
    vi.stubGlobal("fetch", browserFetch);
    vi.stubGlobal("window", {});
    const result = await fetchProviderModels(input);
    expect(result).toEqual({
      ok: false,
      kind: "network",
      detail: "Fetching provider models requires a server connection",
    });
    expect(browserFetch).not.toHaveBeenCalled();
  });
});
