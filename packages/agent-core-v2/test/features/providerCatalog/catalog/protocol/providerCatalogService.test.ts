import { APIError as RawOpenAISDKAPIError } from "openai/error";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { contentsOf } from "@moonshot-ai/core/llm/requester";
import { streamLlmRequest } from "@moonshot-ai/core/llm/stream";
import { supportsLlmUpload } from "#/features/providerCatalog/catalog/model/media";
import type { Model } from "#/features/providerCatalog/catalog/model/catalog";
import {
  getProviderDefinition,
  getProviderDefinitions,
  registerProviderDefinition,
  resolveProviderEndpoint,
} from "#/features/providerCatalog/catalog/provider/provider-definition";
import { ProviderCatalogService } from "#/features/providerCatalog/catalog/providerCatalogService";

const ENV_KEYS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "KIMI_API_KEY",
  "KIMI_BASE_URL",
  "GOOGLE_API_KEY",
  "VERTEXAI_API_KEY",
] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) vi.stubEnv(key, undefined);
});

registerProviderDefinition({
  id: "cap-vendor",
  baseProtocol: "openai",
  capability: (modelName: string) =>
    modelName === "special-model"
      ? {
          image_in: true,
          video_in: false,
          audio_in: false,
          thinking: false,
          tool_use: true,
        }
      : undefined,
});

const registry = new ProviderCatalogService();
const requesterFactory = new ProviderCatalogService();

function modelWith(spec: {
  readonly protocol: Model["protocol"];
  readonly providerType?: string;
  readonly providerName?: string;
  readonly providerOptions?: Model["providerOptions"];
  readonly reasoningKey?: string;
  readonly supportEfforts?: readonly string[];
}): Model {
  return {
    id: "m1",
    aliases: [],
    protocol: spec.protocol,
    spec: {
      provider: spec.providerType ?? spec.protocol,
      name: "wire-model",
      capability: {
        image_in: false,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
      },
      thinking: {
        supportEfforts: spec.supportEfforts,
        adaptiveThinking: spec.providerOptions?.adaptiveThinking,
        alwaysThinking: false,
      },
      maxContextSize: 128000,
    },
    endpoint: { headers: {} },
    providerType: spec.providerType,
    providerName: spec.providerName ?? spec.providerType ?? spec.protocol,
    reasoningKey: spec.reasoningKey,
    providerOptions: spec.providerOptions,
  };
}

describe("supportedProtocols", () => {
  it("lists the four wire protocols and contains neither kimi nor vertexai", () => {
    const protocols = registry.supportedProtocols();
    expect(protocols).toHaveLength(4);
    expect([...protocols].toSorted()).toEqual(
      ["anthropic", "google-genai", "openai", "openai_responses"].toSorted(),
    );
    expect(protocols).not.toContain("kimi");
    expect(protocols).not.toContain("vertexai");
  });
});

describe("resolveAdapterIdentity", () => {
  it("resolves the kimi pair registrations to their vendor protocol bindings", () => {
    expect(registry.resolveAdapterIdentity("openai", "kimi").baseId).toBe(
      "openai",
    );
    expect(
      registry.resolveAdapterIdentity("openai", "kimi").thinkingDriven,
    ).toBe(true);
    expect(
      registry.resolveAdapterIdentity("openai", "kimi")
        .strictThinkingValidation,
    ).toBe(true);
    expect(registry.resolveAdapterIdentity("anthropic", "kimi").baseId).toBe(
      "anthropic",
    );
    expect(
      registry.resolveAdapterIdentity("anthropic", "kimi").thinkingDriven,
    ).toBe(true);
    expect(
      registry.resolveAdapterIdentity("openai_responses", "kimi").baseId,
    ).toBe("openai_responses");
    expect(
      registry.resolveAdapterIdentity("openai_responses", "kimi")
        .thinkingDriven,
    ).toBe(true);
  });

  it("resolves unregistered pairs to the protocol itself with no vendor trait", () => {
    const google = registry.resolveAdapterIdentity("google-genai", "kimi");
    expect(google.baseId).toBe("google-genai");
    expect(google.thinkingDriven).toBeUndefined();
    const unknown = registry.resolveAdapterIdentity("openai", "no-such-vendor");
    expect(unknown.baseId).toBe("openai");
    expect(unknown.thinkingDriven).toBeUndefined();
  });

  it("resolves the no-providerType branch identically", () => {
    const identity = registry.resolveAdapterIdentity("openai");
    expect(identity.baseId).toBe("openai");
    expect(identity.thinkingDriven).toBeUndefined();
  });
});

describe("resolveProviderBaseId", () => {
  it("returns the pair registration’s baseProtocol — the protocol itself by construction", () => {
    expect(registry.resolveProviderBaseId("openai", "kimi")).toBe("openai");
    expect(registry.resolveProviderBaseId("anthropic", "kimi")).toBe(
      "anthropic",
    );
  });

  it("returns the protocol itself otherwise", () => {
    expect(registry.resolveProviderBaseId("google-genai", "kimi")).toBe(
      "google-genai",
    );
    expect(registry.resolveProviderBaseId("openai", "no-such-vendor")).toBe(
      "openai",
    );
    expect(registry.resolveProviderBaseId("openai")).toBe("openai");
  });
});

describe("resolveCapability", () => {
  it("falls back to trait capability hooks before the base catalog", () => {
    const fromTrait = registry.resolveCapability(
      "openai",
      "special-model",
      "cap-vendor",
    );
    expect(fromTrait?.image_in).toBe(true);
    const fromBase = registry.resolveCapability(
      "openai",
      "gpt-4o",
      "cap-vendor",
    );
    expect(fromBase?.image_in).toBe(true);
  });

  it("falls back to the base catalog and then to UNKNOWN", () => {
    expect(registry.resolveCapability("openai", "gpt-4o")?.image_in).toBe(true);
    expect(
      registry.resolveCapability("openai", "mystery-model"),
    ).toBeUndefined();
    expect(
      registry.resolveCapability("anthropic", "claude-opus-4-1")?.thinking,
    ).toBe(true);
  });

  it("kimi declares no vendor-level capability — the base catalog answers instead", () => {
    expect(
      registry.resolveCapability("openai", "kimi-for-coding", "kimi"),
    ).toBeUndefined();
    expect(
      registry.resolveCapability("openai", "gpt-4o", "kimi")?.image_in,
    ).toBe(true);
  });
});

describe("ProviderCatalogService routes", () => {
  it("routes kimi+openai to the kimi trait with the video upload media", () => {
    const resolved = requesterFactory.createRequester(
      modelWith({ protocol: "openai", providerType: "kimi" }),
    );
    expect(contentsOf(resolved).model?.spec?.provider).toBe("openai");
    expect(contentsOf(resolved).model?.spec?.name).toBe("wire-model");
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "video",
      ),
    ).toBe(true);
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "image",
      ),
    ).toBe(true);
  });

  it("routes plain openai without the upload media", () => {
    const resolved = requesterFactory.createRequester(
      modelWith({ protocol: "openai" }),
    );
    expect(contentsOf(resolved).model?.spec?.provider).toBe("openai");
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "video",
      ),
    ).toBe(false);
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "image",
      ),
    ).toBe(false);
    const options = contentsOf(resolved).protocol?.options as {
      detectedReasoningKey?: () => string | undefined;
      onReasoningKey?: (key: string) => void;
    };
    expect(options.detectedReasoningKey?.()).toBeUndefined();
    options.onReasoningKey?.("reasoning_content");
    expect(options.detectedReasoningKey?.()).toBe("reasoning_content");
    const next = requesterFactory.createRequester(
      modelWith({ protocol: "openai" }),
    );
    const nextOptions = contentsOf(next).protocol?.options as {
      detectedReasoningKey?: () => string | undefined;
    };
    expect(nextOptions.detectedReasoningKey?.()).toBe("reasoning_content");
  });

  it("keeps stream business codes out of the real HTTP status at the registry boundary", () => {
    const resolved = requesterFactory.createRequester(
      modelWith({ protocol: "openai", providerType: "kimi" }),
    );
    const decodeError = contentsOf(resolved).protocol?.base?.decodeError;
    const rawError = new RawOpenAISDKAPIError(
      429,
      { message: "backend stream quota", type: "exceeded_current_quota_error" },
      "SDK-composed fallback",
      new Headers(),
    );

    expect(decodeError?.(rawError, "stream")).toMatchObject({
      kind: "quota_exhausted",
      message: "backend stream quota",
      statusCode: undefined,
      retryable: false,
    });
    expect(decodeError?.(rawError)).toMatchObject({
      kind: "quota_exhausted",
      message: "backend stream quota",
      statusCode: 429,
      retryable: false,
    });
  });

  it("reports the wire protocol regardless of beta or vertex provider options", () => {
    const beta = requesterFactory.createRequester(
      modelWith({ protocol: "anthropic", providerOptions: { betaApi: true } }),
    );
    expect(contentsOf(beta).model?.spec?.provider).toBe("anthropic");
    expect(contentsOf(beta).protocol?.options).toMatchObject({ betaApi: true });
    const vertex = requesterFactory.createRequester(
      modelWith({
        protocol: "google-genai",
        providerOptions: { vertexai: true, project: "p", location: "l" },
      }),
    );
    expect(contentsOf(vertex).model?.spec?.provider).toBe("google_genai");
    expect(contentsOf(vertex).protocol?.options).toMatchObject({
      vertexai: true,
      project: "p",
      location: "l",
    });
  });

  it("routes kimi+anthropic with media and explicit beta opt-in", async () => {
    const resolved = requesterFactory.createRequester(
      modelWith({ protocol: "anthropic", providerType: "kimi" }),
    );
    expect(contentsOf(resolved).model?.spec?.provider).toBe("anthropic");
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "video",
      ),
    ).toBe(true);
    expect(
      supportsLlmUpload(
        resolved.request({ content: { messages: [] } }),
        "image",
      ),
    ).toBe(true);

    const urls: string[] = [];
    const terminal: string[] = [];
    const failures: unknown[] = [];
    vi.stubGlobal("fetch", (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      urls.push(new Request(input, init).url);
      const events = [
        {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "wire-model",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "hi" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ];
      return new Response(
        events
          .map(
            (event) =>
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          )
          .join(""),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch);
    const generate = async (providerOptions?: Model["providerOptions"]) => {
      const routed = requesterFactory.createRequester(
        modelWith({
          protocol: "anthropic",
          providerType: "kimi",
          providerOptions,
        }),
      );
      try {
        for await (const event of streamLlmRequest(
          routed.request({
            profile: { systemPrompt: "", tools: [] },
            content: {
              messages: [
                { role: "user", content: [{ type: "text", text: "hi" }] },
              ],
            },
          }),
          { signal: new AbortController().signal },
        )) {
          if (event.type === "llm.ended") terminal.push(event.type);
        }
      } catch (error) {
        failures.push(error);
      }
    };
    await generate();
    await generate({ betaApi: true });
    expect(failures).toEqual([]);
    expect(urls.map((url) => new URL(url).searchParams.get("beta"))).toEqual([
      null,
      "true",
    ]);
    expect(terminal).toEqual(["llm.ended", "llm.ended"]);
  });

  it("carries thinking metadata and model limits onto the resolved LlmModel", () => {
    const resolved = requesterFactory.createRequester(
      modelWith({
        protocol: "anthropic",
        supportEfforts: ["low", "high"],
        providerOptions: {
          supportEfforts: ["low", "high"],
          adaptiveThinking: true,
        },
      }),
    );
    expect(contentsOf(resolved).model?.spec?.maxContextSize).toBe(128000);
    expect(contentsOf(resolved).model?.spec?.thinking).toMatchObject({
      supportEfforts: ["low", "high"],
      adaptiveThinking: true,
    });
  });

  it("wires provider caCert into the requester fetch dispatcher", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kimi-pcs-ca-"));
    try {
      const caPath = join(dir, "ca.pem");
      writeFileSync(
        caPath,
        [
          "-----BEGIN CERTIFICATE-----",
          "MIIDDzCCAfegAwIBAgIUKJGXYcO30Vyes2cnm8xymrhmjQswDQYJKoZIhvcNAQEL",
          "BQAwFzEVMBMGA1UEAwwMVGVzdCBDb3JwIENBMB4XDTI2MTIwNjEzMDUzN1oXDTM2",
          "MTIwMzEzMDUzN1owFzEVMBMGA1UEAwwMVGVzdCBDb3JwIENBMIIBIjANBgkqhkiG",
          "9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3yyH2kjUvq4f5ezFqOo2MwWCuD3cGi8APSLl",
          "PVxGO7VD5ic3EahhWu1paBmHuNy+K/6S8IvGkoz6p0VRAvTUBB/WCZR7EIFxmKoY",
          "7Vw85ms68hNE55iLfZQyw+lz/t2kuGRPVahmuu5Tbr2dJP2IrGY9O4Fn3zQj4kYD",
          "gnMoxY1ivN3isv82ZAiuqDx5OdB86pVomsTyPt28+3rxrc45z6INI6HZZzncTm3L",
          "Xr9meADFc6bBy5NKG7has0FUhPEKgx+BAvzIT8dZ3ccJclgUYWGwqsFG3kznIg8F",
          "I+HfhEq4D76VG4TUdbS2yjYXF2/0yHAADh6c0oYi2/yMkqFjTwIDAQABo1MwUTAd",
          "BgNVHQ4EFgQUbETcB7l+6kyM/Rub9m7L+mkWwOcwHwYDVR0jBBgwFoAUbETcB7l+",
          "6kyM/Rub9m7L+mkWwOcwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOC",
          "AQEApUO3hvzSAyqoJsngsD6pId5f+HO7ttjYt/2vVeFFrawEq+0Gtc7vtsbOjqK8",
          "Sko3WHDH/cR3FK7PuLyI59Knzg653xzQxqgNyZlpHC8rb1oXtiSKmKmLESguHoP6",
          "FMSk8MIt424wC0JGjIdNC2X55DVIo1ya0Wjkdk1w9cRacmZmJvMreDr9gcqJEhI4",
          "P5Ul4BWjQciuJXHOFUnjFsfCo9Ut4aGK6heWFH7XszM4dlM5BH0r1eO4ZgpmIa6r",
          "oe93OGLQ6OaaXcz8Bj/H9pILbQmznz+BtYVc2bNHdIBatZLoYK+7RM8JSdlHFe11",
          "ztwAe05WYEDZiTHd10EsJD7Vtg==",
          "-----END CERTIFICATE-----",
        ].join("\n"),
        "utf8",
      );
      const svc = new ProviderCatalogService();
      svc.loadProviderConfigs(
        {
          corp: {
            type: "openai",
            baseUrl: "https://llm.corp.internal/v1",
            caCert: caPath,
          },
        },
        undefined,
      );
      const fetchStub = vi.fn(
        async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
          new Response('{"error":"ok"}', { status: 400 }),
      );
      vi.stubGlobal("fetch", fetchStub);

      const resolved = svc.createRequester(
        modelWith({ protocol: "openai", providerName: "corp" }),
      );
      await contentsOf(resolved).endpoint?.fetch?.(
        "https://llm.corp.internal/v1/chat/completions",
        {
          method: "POST",
        },
      );
      expect(fetchStub.mock.calls[0]?.[1]).toMatchObject({
        method: "POST",
        dispatcher: expect.any(Object),
      });

      svc.loadProviderConfigs(
        {
          geminiCa: {
            type: "google-genai",
            baseUrl: "https://gemini.corp.internal",
            caCert: caPath,
          },
          geminiPlain: {
            type: "google-genai",
            baseUrl: "https://gemini.example.test",
          },
        },
        undefined,
      );
      const geminiWithCa = svc.createRequester(
        modelWith({ protocol: "google-genai", providerName: "geminiCa" }),
      );
      expect(contentsOf(geminiWithCa).endpoint?.fetch).toBeTypeOf("function");
      await contentsOf(geminiWithCa).endpoint?.fetch?.(
        "https://gemini.corp.internal/v1beta/models",
        { method: "POST" },
      );
      expect(fetchStub.mock.calls[1]?.[1]).toMatchObject({
        method: "POST",
        dispatcher: expect.any(Object),
      });

      const geminiPlain = svc.createRequester(
        modelWith({ protocol: "google-genai", providerName: "geminiPlain" }),
      );
      expect(contentsOf(geminiPlain).endpoint?.fetch).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("resolveProviderEndpoint", () => {
  it("resolves the kimi endpoint chain from process.env", () => {
    vi.stubEnv("KIMI_API_KEY", "sk-kimi-env");
    expect(resolveProviderEndpoint("kimi")).toEqual({
      apiKey: "sk-kimi-env",
      baseUrl: "https://api.moonshot.ai/v1",
    });
  });

  it("reads a caller-supplied env bag instead of process.env", () => {
    vi.stubEnv("KIMI_API_KEY", "sk-kimi-env");
    expect(
      resolveProviderEndpoint("kimi", {
        KIMI_BASE_URL: "https://example.com/v1",
      }),
    ).toEqual({
      baseUrl: "https://example.com/v1",
    });
  });

  it("aggregates the google-genai chain with the legacy vertex precedence", () => {
    expect(
      resolveProviderEndpoint("google-genai", {
        VERTEXAI_API_KEY: "vertex-env-key",
        GOOGLE_API_KEY: "google-env-key",
      }),
    ).toEqual({ apiKey: "vertex-env-key" });
    expect(
      resolveProviderEndpoint("google-genai", {
        GOOGLE_API_KEY: "google-env-key",
      }),
    ).toEqual({
      apiKey: "google-env-key",
    });
    expect(
      resolveProviderEndpoint("google-genai", {
        GOOGLE_VERTEX_BASE_URL: "https://vertex.example.test",
        GOOGLE_GEMINI_BASE_URL: "https://gemini.example.test",
      }),
    ).toEqual({ baseUrl: "https://vertex.example.test" });
    expect(
      resolveProviderEndpoint("google-genai", {
        GOOGLE_GEMINI_BASE_URL: "https://gemini.example.test",
      }),
    ).toEqual({ baseUrl: "https://gemini.example.test" });
  });

  it("returns {} for unregistered vendors", () => {
    expect(resolveProviderEndpoint("no-such-vendor")).toEqual({});
  });
});

describe("kimi provider definitions", () => {
  it("registers one definition per transport, with shared vendor-level facts", () => {
    const native = getProviderDefinition("kimi", "openai");
    const anthropic = getProviderDefinition("kimi", "anthropic");
    const responses = getProviderDefinition("kimi", "openai_responses");
    expect(native?.baseProtocol).toBe("openai");
    expect(native?.requester).toBeDefined();
    expect(anthropic?.baseProtocol).toBe("anthropic");
    expect(anthropic?.requester).toBeDefined();
    expect(responses?.baseProtocol).toBe("openai_responses");
    expect(responses?.requester).toBeDefined();
    for (const definition of [native, anthropic, responses]) {
      expect(definition?.endpoint).toEqual({
        apiKeyEnv: "KIMI_API_KEY",
        baseUrlEnv: "KIMI_BASE_URL",
        defaultBaseUrl: "https://api.moonshot.ai/v1",
      });
      expect(definition?.hostHeaders).toBe("full");
      expect(definition?.modelSource).toBe("oauth-catalog");
    }
  });

  it("answers id-level queries and reports unregistered pairs", () => {
    expect(getProviderDefinition("kimi")?.baseProtocol).toBe("openai");
    expect(getProviderDefinitions("kimi")).toHaveLength(3);
    expect(getProviderDefinition("kimi", "google-genai")).toBeUndefined();
  });

  it("allows the same id on several protocols but rejects a duplicate (id, baseProtocol) pair", () => {
    registerProviderDefinition({
      id: "pair-vendor",
      baseProtocol: "openai",
    });
    registerProviderDefinition({
      id: "pair-vendor",
      baseProtocol: "anthropic",
    });
    expect(getProviderDefinition("pair-vendor", "openai")).toBeDefined();
    expect(getProviderDefinition("pair-vendor", "anthropic")).toBeDefined();
    expect(() =>
      registerProviderDefinition({
        id: "pair-vendor",
        baseProtocol: "openai",
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registerProviderDefinition({
        id: "kimi",
        baseProtocol: "openai",
      }),
    ).toThrow(/already registered/);
  });
});
