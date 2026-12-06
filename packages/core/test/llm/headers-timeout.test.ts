import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const TEST_CA_PEM = [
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
].join("\n");

import {
  createLlmHeadersTimeoutFetch,
  getLlmHeadersTimeoutDispatcher,
  LLM_HEADERS_TIMEOUT_ENV,
  resolveLlmHeadersTimeoutMs,
} from "#/llm/transport/headers-timeout";

describe("LLM headers timeout", () => {
  it("as an API consumer, I want positive bounded header timeouts accepted and invalid values rejected", () => {
    expect(resolveLlmHeadersTimeoutMs({})).toBeUndefined();
    expect(
      resolveLlmHeadersTimeoutMs({ [LLM_HEADERS_TIMEOUT_ENV]: "" }),
    ).toBeUndefined();
    expect(
      resolveLlmHeadersTimeoutMs({ [LLM_HEADERS_TIMEOUT_ENV]: "45000" }),
    ).toBe(45_000);
    expect(
      resolveLlmHeadersTimeoutMs({ [LLM_HEADERS_TIMEOUT_ENV]: " 1 " }),
    ).toBe(1);
    for (const value of ["abc", "0", "-1", "1.5", "3000000000"]) {
      expect(() =>
        resolveLlmHeadersTimeoutMs({ [LLM_HEADERS_TIMEOUT_ENV]: value }),
      ).toThrow(LLM_HEADERS_TIMEOUT_ENV);
    }
  });

  it("as an API consumer, I want a dispatcher added only when header timeouts are enabled", async () => {
    const fetchStub = vi.fn(
      async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
        new Response("ok"),
    );
    vi.stubGlobal("fetch", fetchStub);

    await createLlmHeadersTimeoutFetch({})("https://example.test");
    expect(fetchStub.mock.calls[0]?.[1]).toBeUndefined();

    await createLlmHeadersTimeoutFetch({ [LLM_HEADERS_TIMEOUT_ENV]: "45000" })(
      "https://example.test",
      { method: "POST" },
    );
    expect(fetchStub.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      dispatcher: expect.any(Object),
    });
  });

  it("as an API consumer, I want HTTP proxies supported while SOCKS and invalid proxies keep the default dispatcher", () => {
    expect(
      getLlmHeadersTimeoutDispatcher(45_000, {
        HTTP_PROXY: "http://127.0.0.1:3128",
        no_proxy: "localhost",
      }),
    ).toBeDefined();
    expect(
      getLlmHeadersTimeoutDispatcher(45_000, {
        ALL_PROXY: "socks5://127.0.0.1:1080",
      }),
    ).toBeUndefined();
    expect(
      getLlmHeadersTimeoutDispatcher(45_000, {
        HTTP_PROXY: "not-a-url",
      }),
    ).toBeUndefined();
  });

  it("attaches a custom CA dispatcher even without a headers timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kimi-ca-"));
    try {
      const caPath = join(dir, "corp-ca.pem");
      writeFileSync(caPath, TEST_CA_PEM, "utf8");
      expect(
        getLlmHeadersTimeoutDispatcher(
          undefined,
          { ALL_PROXY: "socks5://127.0.0.1:1080" },
          caPath,
        ),
      ).toBeDefined();
      const fetchStub = vi.fn(
        async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
          new Response("ok"),
      );
      vi.stubGlobal("fetch", fetchStub);

      await createLlmHeadersTimeoutFetch({}, { caCert: caPath })(
        "https://example.test",
        {
          method: "POST",
        },
      );
      expect(fetchStub.mock.calls[0]?.[1]).toMatchObject({
        method: "POST",
        dispatcher: expect.any(Object),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects clearly when a configured CA certificate file cannot be read", async () => {
    await expect(
      createLlmHeadersTimeoutFetch(
        {},
        { caCert: "/nonexistent/path/ca.pem" },
      )("https://example.test"),
    ).rejects.toThrow(/Failed to read CA certificate file/);
  });

  it('surfaces TLS certificate error codes instead of bare "fetch failed"', async () => {
    const tlsCause = Object.assign(
      new Error("unable to verify the first certificate"),
      {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      },
    );
    const fetchError = new TypeError("fetch failed", { cause: tlsCause });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(fetchError));

    await expect(
      createLlmHeadersTimeoutFetch({})("https://example.test"),
    ).rejects.toThrow(
      /TLS certificate verification failed \(UNABLE_TO_VERIFY_LEAF_SIGNATURE/,
    );

    const genericError = new TypeError("fetch failed", {
      cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(genericError));
    await expect(
      createLlmHeadersTimeoutFetch({})("https://example.test"),
    ).rejects.toBe(genericError);
  });
});
