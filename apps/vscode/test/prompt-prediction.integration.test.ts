import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KimiConfig } from "@moonshot-ai/kimi-code-sdk";
import { say, startFakeModel, type FakeModel } from "@moonshot-ai/testkit/model";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KimiRuntime } from "../src/runtime/kimi-runtime";

const MODEL_ALIAS = "vscode-prediction-test";

describe("KimiRuntime prompt prediction defaults", () => {
  let rootDir: string | undefined;
  let model: FakeModel | undefined;
  let runtime: KimiRuntime | undefined;

  afterEach(async () => {
    if (runtime !== undefined) {
      const current = runtime;
      runtime = undefined;
      await current.dispose();
    }
    if (model !== undefined) {
      const current = model;
      model = undefined;
      try {
        current.verify();
      } finally {
        await current.close();
      }
    }
    if (rootDir !== undefined) {
      await rm(rootDir, { recursive: true, force: true });
      rootDir = undefined;
    }
  });

  async function boot(config?: Pick<KimiConfig, "promptPrediction">): Promise<{ workDir: string }> {
    rootDir = await mkdtemp(join(tmpdir(), "kimi-vscode-prediction-"));
    const homeDir = join(rootDir, "home");
    const workDir = join(rootDir, "workspace");
    await Promise.all([mkdir(homeDir), mkdir(workDir)]);
    model = await startFakeModel();
    model.route(
      "prediction",
      (req) => (req.body as { response_format?: { json_schema?: { name?: string } } } | undefined)
        ?.response_format?.json_schema?.name === "next_prompt_prediction",
    );
    runtime = new KimiRuntime({
      homeDir,
      version: "0.0.0-test",
      broadcast: () => undefined,
      captureBaseline: () => undefined,
      log: () => undefined,
    });
    await runtime.harness.setConfig({
      providers: {
        local: {
          type: "openai",
          baseUrl: model.baseUrl,
          apiKey: "sk-test",
        },
      },
      models: {
        [MODEL_ALIAS]: {
          provider: "local",
          model: "mock-model",
          maxContextSize: 128_000,
        },
      },
      defaultModel: MODEL_ALIAS,
      ...config,
    });
    return { workDir };
  }

  async function flushModelRequests(): Promise<void> {
    const response = await fetch(`${model!.baseUrl}/models`);
    expect(response.ok).toBe(true);
  }

  it("sends only the main turn request by default", async () => {
    const { workDir } = await boot();
    model!.script(say("Hello from VS Code!"));
    const session = await runtime!.openSession({
      webviewId: "view-1",
      workDir,
      model: MODEL_ALIAS,
      effort: "off",
      yoloMode: true,
    });

    await session.prompt("hello");
    await flushModelRequests();

    expect(model!.requests("prediction")).toHaveLength(0);
    expect(model!.requests()).toHaveLength(1);
  });

  it("predicts once when [prompt_prediction] is explicitly enabled", async () => {
    const { workDir } = await boot({ promptPrediction: { enabled: true } });
    model!.script(say("Hello from VS Code!"));
    model!.lane("prediction").script(say(JSON.stringify({ show: "yes", message: "run the tests" })));
    model!.expectCacheBreak("prediction adds response_format header", { at: "header" });
    const session = await runtime!.openSession({
      webviewId: "view-1",
      workDir,
      model: MODEL_ALIAS,
      effort: "off",
      yoloMode: true,
    });

    await session.prompt("hello");
    await vi.waitFor(() => expect(model!.requests("prediction")).toHaveLength(1));
    expect(model!.requests()).toHaveLength(2);
  });
});
