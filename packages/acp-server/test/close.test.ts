import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ensureMainAgent,
  getLiveSessionById,
  HostFileSystem,
  HostProcessService,
  IAgentEnvironmentBindingService,
  IAgentEnvironmentService,
  IAgentLifecycleService,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IEnvironmentService,
  ISessionManager,
} from "@moonshot-ai/agent-core-v2";
import {
  removeDirectory,
  writeKimiConfig,
} from "@moonshot-ai/testkit/fixtures";
import {
  call,
  createFakeModel,
  fakeModelConfig,
  say,
  type FakeModel,
} from "@moonshot-ai/testkit/model";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeEnvironment } from "../../agent-core-v2/test/environment/stubs";
import { log } from "../src/log";
import { createTestClient, type TestClient } from "./_helpers/acpClient";

const HISTORY_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);

interface SessionUpdateWire {
  readonly sessionId?: string;
  readonly update?: {
    readonly sessionUpdate?: string;
    readonly content?: { readonly text?: string };
  };
}

function historyUpdatesOf(
  messages: readonly { readonly params?: unknown }[],
  sessionId: string,
): SessionUpdateWire[] {
  return messages
    .map((message) => message.params as SessionUpdateWire)
    .filter(
      (params) =>
        params.sessionId === sessionId &&
        HISTORY_UPDATES.has(params.update?.sessionUpdate ?? ""),
    );
}

describe("acp-server session/close", () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;

  afterEach(async () => {
    if (client !== undefined) {
      await client.close();
      client = undefined;
    }
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), "acp-close-"));
    client = await createTestClient({ homeDir });
    await client.send("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    return client;
  }

  it("advertises the close capability and closes a live session", async () => {
    const c = await boot();
    const init = (await c.send("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    })) as {
      agentCapabilities?: { sessionCapabilities?: { close?: unknown } };
    };
    expect(init.agentCapabilities?.sessionCapabilities?.close).toBeDefined();

    const created = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as {
      sessionId: string;
    };
    await c.send("session/close", { sessionId: created.sessionId });

    await expect(
      c.send("session/prompt", { sessionId: created.sessionId, prompt: [] }),
    ).rejects.toThrow();
    await c.close();
    await expect(c.close()).resolves.toBeUndefined();
  }, 30_000);

  it("closing an unknown sessionId is a best-effort no-op", async () => {
    const c = await boot();
    await expect(
      c.send("session/close", { sessionId: "does-not-exist" }),
    ).resolves.toEqual({});
  }, 30_000);

  async function mainBinding(sessionId: string) {
    const session = getLiveSessionById(
      client!.server.core.accessor,
      sessionId,
    )!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor
      .get(IAgentLifecycleService)
      .handleOf(main.agentId)!;
    return agent.accessor.get(IAgentEnvironmentBindingService);
  }

  it("keeps local tools after repeated load/close and a terminal-style resume", async () => {
    const c = await boot();
    const created = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    for (let i = 0; i < 2; i++) {
      await c.send("session/load", {
        sessionId: created.sessionId,
        cwd: homeDir,
        mcpServers: [],
      });
    }
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe(
      "local",
    );
    await c.send("session/close", { sessionId: created.sessionId });

    expect(await c.server.klient.session(created.sessionId).restore()).toBe(
      true,
    );
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe(
      "local",
    );
    const session = getLiveSessionById(
      c.server.core.accessor,
      created.sessionId,
    )!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor
      .get(IAgentLifecycleService)
      .handleOf(main.agentId)!;
    const tool = agent.accessor.get(IAgentToolRegistryService).resolve("Bash");
    expect(tool, 'Tool "Bash" not found').toBeDefined();
    const execution = await tool!.resolveExecution({
      command: "printf local_shell_ok",
    });
    if (execution.isError === true)
      throw new Error(JSON.stringify(execution.output));
    const result = await execution.execute({
      turnId: 1,
      toolCallId: "local-after-acp-preview",
      signal: new AbortController().signal,
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.output)).toContain("local_shell_ok");
  }, 30_000);

  it("repairs a persisted ACP binding and reactivates tools when loading", async () => {
    const c = await boot();
    const created = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    await c.server.klient.session(created.sessionId).close();

    const files = await readdir(homeDir!, { recursive: true });
    const wirePath = files.find((path) => path.endsWith("wire.jsonl"))!;
    const records = (await readFile(join(homeDir!, wirePath), "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) => JSON.parse(line) as { type?: string; environmentId?: string },
      );
    const index = records.findIndex(
      (record) => record.type === "environment.set_binding",
    );
    expect(index).toBeGreaterThanOrEqual(0);
    records[index]!.environmentId = `acp:${created.sessionId}`;
    await writeFile(
      join(homeDir!, wirePath),
      `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
    );

    await c.send("session/load", {
      sessionId: created.sessionId,
      cwd: homeDir,
      mcpServers: [],
    });
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe(
      "local",
    );
    const session = getLiveSessionById(
      c.server.core.accessor,
      created.sessionId,
    )!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor
      .get(IAgentLifecycleService)
      .handleOf(main.agentId)!;
    const tool = agent.accessor.get(IAgentToolRegistryService).resolve("Bash");
    expect(tool, 'Tool "Bash" not found after legacy repair').toBeDefined();
    await c.send("session/close", { sessionId: created.sessionId });
    expect(await c.server.klient.session(created.sessionId).restore()).toBe(
      true,
    );
    expect((await mainBinding(created.sessionId)).current.environmentId).toBe(
      "local",
    );
  }, 30_000);

  it("keeps a disconnected remote binding and closes without using it", async () => {
    const c = await boot();
    const remote = fakeEnvironment("test-remote", "one");
    await c.server.core.accessor.get(IEnvironmentService).addProvider({
      id: "test-remote",
      attach: async (host) => {
        host.registerEnvironment(
          Object.assign(remote, {
            fs: new HostFileSystem(),
            process: new HostProcessService(),
          }),
        );
        return { dispose: () => {} };
      },
    });
    const created = await c.server.core.accessor.get(ISessionManager).create({
      workDir: homeDir!,
      environmentId: "test-remote",
      environmentCwd: homeDir,
    });
    await c.send("session/load", {
      sessionId: created.id,
      cwd: homeDir,
      mcpServers: [],
    });
    const session = getLiveSessionById(c.server.core.accessor, created.id)!;
    const main = await ensureMainAgent(session);
    const agent = session.accessor
      .get(IAgentLifecycleService)
      .handleOf(main.agentId)!;
    expect(agent.accessor.get(IAgentEnvironmentBindingService).current).toEqual(
      {
        environmentId: "test-remote",
        cwd: homeDir,
      },
    );
    const lease = agent.accessor.get(IAgentEnvironmentService).acquire();
    expect(lease.environment.identity.environmentId).toBe("test-remote");
    lease.dispose();
    const binding = agent.accessor.get(IAgentEnvironmentBindingService);
    remote.setStatus("disconnected");
    await c.send("session/close", { sessionId: created.id });
    expect(binding.current).toEqual({
      environmentId: "test-remote",
      cwd: homeDir,
    });
    remote.setStatus("ready");
    expect(await c.server.klient.session(created.id).restore()).toBe(true);
    expect((await mainBinding(created.id)).current).toEqual({
      environmentId: "test-remote",
      cwd: homeDir,
    });
  }, 30_000);

  it("client close / server shutdown closes all active sessions cleanly", async () => {
    const c = await boot();
    const s1 = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    const s2 = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    expect(s1.sessionId).toBeDefined();
    expect(s2.sessionId).toBeDefined();
    await expect(c.close()).resolves.toBeUndefined();
  }, 30_000);

  it("server shutdown awaits in-flight session teardowns and cleans up cleanly", async () => {
    const c = await boot();
    const s = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    const closeReq = c.send("session/close", { sessionId: s.sessionId });
    const shutdown = c.close();
    await expect(Promise.all([closeReq, shutdown])).resolves.toBeDefined();
  }, 30_000);

  it("deleteSession following an in-flight closeSession still deletes the session", async () => {
    const c = await boot();
    const s = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    const closeReq = c.send("session/close", { sessionId: s.sessionId });
    const deleteReq = c.send("session/delete", { sessionId: s.sessionId });
    await Promise.all([closeReq, deleteReq]);
    await expect(
      c.send("session/delete", { sessionId: s.sessionId }),
    ).rejects.toThrow();
  }, 30_000);

  it("server shutdown drains replacement deleteSession following an in-flight closeSession", async () => {
    const c = await boot();
    const s = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as { sessionId: string };
    const closeReq = c.send("session/close", { sessionId: s.sessionId });
    const deleteReq = c.send("session/delete", { sessionId: s.sessionId });
    const shutdown = c.close();
    await expect(
      Promise.all([closeReq, deleteReq, shutdown]),
    ).resolves.toBeDefined();
  }, 30_000);

  it.each([false, true])(
    "server shutdown drains in-flight session activations before closing (cleanupRejects=%s)",
    async (cleanupRejects) => {
      const c = await boot();
      let markCreateStarted!: () => void;
      const createStarted = new Promise<void>((resolve) => {
        markCreateStarted = resolve;
      });
      let releaseCreate!: () => void;
      const createGate = new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      const originalCreate = c.server.klient.global.sessions.create.bind(
        c.server.klient.global.sessions,
      );
      let createdId: string | undefined;
      vi.spyOn(c.server.klient.global.sessions, "create").mockImplementation(
        async (args) => {
          markCreateStarted();
          await createGate;
          const meta = await originalCreate(args);
          createdId = meta.id;
          return meta;
        },
      );
      const closedIds: string[] = [];
      const originalSession = c.server.klient.session.bind(c.server.klient);
      vi.spyOn(c.server.klient, "session").mockImplementation((id) => {
        const handle = originalSession(id);
        const originalClose = handle.close.bind(handle);
        vi.spyOn(handle, "close").mockImplementation(async () => {
          closedIds.push(id);
          await originalClose();
          if (cleanupRejects) {
            throw new Error("forced activation cleanup failure");
          }
        });
        return handle;
      });

      const newReq = c.send("session/new", { cwd: homeDir, mcpServers: [] });
      await createStarted;

      let shutdownSettled = false;
      const shutdown = c.close().then(
        () => {
          shutdownSettled = true;
        },
        (error: unknown) => {
          shutdownSettled = true;
          throw error;
        },
      );
      void shutdown.catch(() => {});
      await Promise.resolve();
      expect(shutdownSettled).toBe(false);

      try {
        releaseCreate();
        await expect(newReq).rejects.toThrow("ACP server is closing");
        const shutdownOutcome = await shutdown.then(
          () => ({ rejected: false as const }),
          (error: unknown) => ({
            rejected: true as const,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        expect(shutdownOutcome).toEqual(
          cleanupRejects
            ? { rejected: true, message: "forced activation cleanup failure" }
            : { rejected: false },
        );
        expect(shutdownSettled).toBe(true);
        expect(createdId).toBeDefined();
        expect(closedIds).toContain(createdId);
      } finally {
        if (cleanupRejects) {
          await c.disconnect();
          client = undefined;
        }
      }
    },
    30_000,
  );

  it("server shutdown preserves error from concurrent teardown that rejects while draining activation", async () => {
    const c = await boot();
    const existing = (await c.send("session/new", {
      cwd: homeDir,
      mcpServers: [],
    })) as {
      sessionId: string;
    };

    let markCreateStarted!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const originalCreate = c.server.klient.global.sessions.create.bind(
      c.server.klient.global.sessions,
    );
    vi.spyOn(c.server.klient.global.sessions, "create").mockImplementation(
      async (args) => {
        markCreateStarted();
        await createGate;
        return originalCreate(args);
      },
    );

    let markTeardownStarted!: () => void;
    const teardownStarted = new Promise<void>((resolve) => {
      markTeardownStarted = resolve;
    });
    let releaseTeardown!: () => void;
    const teardownGate = new Promise<void>((resolve) => {
      releaseTeardown = resolve;
    });
    const originalSession = c.server.klient.session.bind(c.server.klient);
    vi.spyOn(c.server.klient, "session").mockImplementation((id) => {
      const handle = originalSession(id);
      if (id === existing.sessionId) {
        const originalClose = handle.close.bind(handle);
        vi.spyOn(handle, "close").mockImplementation(async () => {
          await originalClose();
          markTeardownStarted();
          await teardownGate;
          throw new Error("forced concurrent teardown failure");
        });
      }
      return handle;
    });

    const newReq = c.send("session/new", { cwd: homeDir, mcpServers: [] });
    void newReq.catch(() => {});
    await createStarted;
    const closeReq = c.send("session/close", { sessionId: existing.sessionId });
    void closeReq.catch(() => {});
    await teardownStarted;

    const shutdown = c.close();
    void shutdown.catch(() => {});

    try {
      releaseTeardown();
      await expect(closeReq).rejects.toThrow();
      releaseCreate();
      await expect(newReq).rejects.toThrow("ACP server is closing");
      await expect(shutdown).rejects.toThrow(
        "forced concurrent teardown failure",
      );
    } finally {
      await c.disconnect();
      client = undefined;
    }
  }, 30_000);

  it("closeSession succeeds even when concurrent deleteSession for an unknown id fails", async () => {
    const c = await boot();
    const unknownId = "nonexistent-session-id";
    const deleteReq = c.send("session/delete", { sessionId: unknownId });
    const closeReq = c.send("session/close", { sessionId: unknownId });

    await expect(deleteReq).rejects.toThrow();
    await expect(closeReq).resolves.toBeDefined();
  }, 30_000);

  it("automatic server shutdown does not trigger unhandledRejection and logs error when session close rejects", async () => {
    let unhandled: unknown;
    const onUnhandled = (err: unknown) => {
      unhandled = err;
    };
    process.on("unhandledRejection", onUnhandled);
    const logSpy = vi.spyOn(log, "error").mockImplementation(() => {});
    try {
      const c = await boot();
      await c.send("session/new", { cwd: homeDir, mcpServers: [] });
      vi.spyOn(c.server.klient, "session").mockImplementation((() => ({
        close: vi
          .fn()
          .mockRejectedValueOnce(new Error("forced teardown failure")),
      })) as unknown as typeof c.server.klient.session);
      await c.disconnect();
      await c.server.conn.closed;
      await vi.waitFor(() => {
        expect(logSpy).toHaveBeenCalledWith(
          "acp: automatic session teardown failed on connection close",
          expect.objectContaining({
            error: expect.stringContaining("forced teardown failure"),
          }),
        );
      });
      expect(unhandled).toBeUndefined();
    } finally {
      await client?.server.close().catch(() => {});
      client = undefined;
      logSpy.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  }, 30_000);
});

describe("acp-server session/resume after session/close", () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async () => {
    if (client !== undefined) {
      await client.close();
      client = undefined;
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
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(): Promise<{
    client: TestClient;
    model: FakeModel;
    project: string;
  }> {
    homeDir = await mkdtemp(join(tmpdir(), "acp-resume-"));
    const project = join(homeDir, "project");
    await mkdir(project);
    await writeFile(join(project, "notes.txt"), "the launch is on Tuesday\n");
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, fakeModelConfig(model, { type: "openai" }));
    client = await createTestClient({ homeDir });
    await client.send("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    return { client, model, project };
  }

  async function sessionWithOneExchange(
    c: TestClient,
    project: string,
  ): Promise<string> {
    const created = (await c.send("session/new", {
      cwd: project,
      mcpServers: [],
    })) as { sessionId: string };
    await c.waitForSessionUpdate("available_commands_update", 10_000);
    const first = (await c.send("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "When is the launch?" }],
    })) as { stopReason: string };
    expect(first.stopReason).toBe("end_turn");
    return created.sessionId;
  }

  it("reopens a closed session without replaying its history, and the next prompt still carries the earlier exchange", async () => {
    const { client: c, model: m, project } = await boot();
    m.script(
      call("Read", { path: "notes.txt" }, { id: "call_read" }),
      say("The launch is on Tuesday."),
      say("It moved to Wednesday."),
    );
    const sessionId = await sessionWithOneExchange(c, project);
    expect(
      historyUpdatesOf(c.sessionUpdates(), sessionId).map(
        (params) => params.update?.sessionUpdate,
      ),
    ).toContain("tool_call");

    await c.send("session/close", { sessionId });
    const beforeResume = c.sessionUpdates().length;
    const resumed = (await c.send("session/resume", {
      sessionId,
      cwd: project,
      mcpServers: [],
    })) as { configOptions?: unknown; modes?: unknown };
    expect(resumed.configOptions).toBeDefined();
    expect(resumed.modes).toBeDefined();
    expect(
      historyUpdatesOf(c.sessionUpdates().slice(beforeResume), sessionId),
    ).toEqual([]);

    const second = (await c.send("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Did it move?" }],
    })) as { stopReason: string };

    expect(second.stopReason).toBe("end_turn");
    const afterResume = historyUpdatesOf(
      c.sessionUpdates().slice(beforeResume),
      sessionId,
    );
    expect(afterResume.map((params) => params.update?.sessionUpdate)).toEqual([
      "agent_message_chunk",
    ]);
    expect(afterResume[0]?.update?.content?.text).toBe(
      "It moved to Wednesday.",
    );
    const last = m.requests().at(-1)?.rawBody ?? "";
    expect(m.requests()).toHaveLength(3);
    expect(last).toContain("When is the launch?");
    expect(last).toContain("the launch is on Tuesday");
    expect(last).toContain("The launch is on Tuesday.");
    expect(last).toContain("Did it move?");
  }, 30_000);

  it("refuses a prompt to a closed session, and the editor can still list it and resume it to keep chatting", async () => {
    const { client: c, model: m, project } = await boot();
    m.script(say("First answer."), say("Second answer."));
    const sessionId = await sessionWithOneExchange(c, project);

    await c.send("session/close", { sessionId });

    await expect(
      c.send("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "Still there?" }],
      }),
    ).rejects.toThrow();
    expect(m.requests()).toHaveLength(1);
    const listed = (await c.send("session/list", {})) as {
      sessions: { sessionId: string }[];
    };
    expect(listed.sessions.map((session) => session.sessionId)).toContain(
      sessionId,
    );

    await c.send("session/resume", { sessionId, cwd: project, mcpServers: [] });
    const again = (await c.send("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Back again." }],
    })) as { stopReason: string };

    expect(again.stopReason).toBe("end_turn");
    expect(m.requests()).toHaveLength(2);
    expect(m.requests()[1]?.rawBody).toContain("First answer.");
    expect(m.requests()[1]?.rawBody).not.toContain("Still there?");
  }, 30_000);

  it.each(["session/close", "session/delete", "disconnect"] as const)(
    "waits for pending tool resolution during %s and classifies cancellation as aborted",
    async (mode) => {
      const { client: c, model: m, project } = await boot();
      m.script(
        call(
          "PendingResolve",
          {},
          { id: "call_pending_resolve", invalid: true },
        ),
      );
      const created = (await c.send("session/new", {
        cwd: project,
        mcpServers: [],
      })) as { sessionId: string };
      await c.waitForSessionUpdate("available_commands_update", 10_000);

      let markPrepareEntered!: () => void;
      const prepareEntered = new Promise<void>((resolve) => {
        markPrepareEntered = resolve;
      });
      let releasePrepare = () => {};
      const prepareGate = new Promise<void>((resolve) => {
        releasePrepare = resolve;
      });
      try {
        const session = getLiveSessionById(
          c.server.core.accessor,
          created.sessionId,
        )!;
        const main = await ensureMainAgent(session);
        const agent = session.accessor
          .get(IAgentLifecycleService)
          .handleOf(main.agentId)!;
        const toolExecutor = agent.accessor.get(IAgentToolExecutorService);
        agent.accessor.get(IAgentToolRegistryService).register({
          name: "PendingResolve",
          description: "Parks resolution until released",
          parameters: { type: "object", additionalProperties: true },
          resolveExecution: async () => {
            markPrepareEntered();
            await prepareGate;
            throw new Error("late prepare failure after teardown");
          },
        });

        const promptPromise = c.send("session/prompt", {
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "Run pending tool" }],
        });
        await prepareEntered;
        const handler = toolExecutor.handlerForCall("call_pending_resolve");
        expect(handler).toBeDefined();
        expect(handler!.snapshot().phase).toBe("resolve");

        let teardownSettled = false;
        const teardownPromise = (async () => {
          if (mode === "session/close") {
            await c.send("session/close", { sessionId: created.sessionId });
          } else if (mode === "session/delete") {
            await c.send("session/delete", { sessionId: created.sessionId });
          } else {
            await c.disconnect();
            await c.server.conn.closed;
            await c.server.close();
            client = undefined;
          }
          teardownSettled = true;
        })();

        await vi.waitFor(() => {
          expect(handler!.snapshot().status).toBe("stopping");
        });
        expect(teardownSettled).toBe(false);

        releasePrepare();
        await teardownPromise;
        expect(teardownSettled).toBe(true);
        const settled = await handler!.wait();
        expect(settled.outcome.type).toBe("aborted");
        if (mode !== "disconnect") {
          await promptPromise.catch(() => undefined);
        }
      } finally {
        releasePrepare();
      }
    },
    30_000,
  );
});
