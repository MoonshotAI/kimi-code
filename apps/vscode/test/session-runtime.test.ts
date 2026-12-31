import type {
  ApprovalHandler,
  ApprovalRequest,
  Event,
  JsonObject,
  PermissionMode,
  PromptInput,
  QuestionHandler,
  QuestionRequest,
  Session,
  SessionSummary,
} from "@moonshot-ai/kimi-code-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Events } from "../shared/bridge";
import { runHostSlashCommand } from "../src/handlers/slash-command";
import type { HandlerContext } from "../src/handlers/types";
import type { LegacyApprovalFlags } from "../src/runtime/legacy-approval";
import { SessionRuntime } from "../src/runtime/session-runtime";

vi.mock("vscode", () => ({}));

interface BroadcastRecord {
  readonly event: string;
  readonly data: unknown;
  readonly webviewId?: string;
}

interface BaselineRecord {
  readonly session: Pick<SessionSummary, "id" | "workDir" | "metadata">;
  readonly filePath: string;
  readonly webviewIds: readonly string[];
}

interface FakeSessionBoundary {
  readonly session: Session;
  readonly promptInputs: Array<string | PromptInput>;
  readonly steerInputs: Array<string | PromptInput>;
  readonly handlerInstallations: { approval: number; question: number };
  readonly metadataUpdates: JsonObject[];
  readonly setPermissions: PermissionMode[];
  readonly subscriptionCount: () => number;
  readonly cancelCount: () => number;
  readonly cancelCompactionCount: () => number;
  readonly closeCount: () => number;
  emit(event: Event): void;
  rejectNextPrompt(error: Error): void;
  rejectNextMetadataUpdate(error: Error): void;
  requestApproval(request: ApprovalRequest): Promise<Awaited<ReturnType<ApprovalHandler>>>;
  requestQuestion(request: QuestionRequest): Promise<Awaited<ReturnType<QuestionHandler>>>;
}

const DEFAULT_LEGACY_APPROVAL: LegacyApprovalFlags = { yolo: false, afk: false };

function createFakeSession(): FakeSessionBoundary {
  const listeners = new Set<(event: Event) => void>();
  const promptInputs: Array<string | PromptInput> = [];
  const steerInputs: Array<string | PromptInput> = [];
  const handlerInstallations = { approval: 0, question: 0 };
  const metadataUpdates: JsonObject[] = [];
  const setPermissions: PermissionMode[] = [];
  let approvalHandler: ApprovalHandler | undefined;
  let questionHandler: QuestionHandler | undefined;
  let nextPromptError: Error | undefined;
  let nextMetadataError: Error | undefined;
  let subscriptions = 0;
  let cancellations = 0;
  let compactionCancellations = 0;
  let closes = 0;
  let permission: PermissionMode = "manual";

  const summary: SessionSummary = {
    id: "session-1",
    workDir: "/workspace",
    sessionDir: "/home/sessions/session-1",
    createdAt: 1,
    updatedAt: 2,
    metadata: { source: "vscode-test" },
  };

  const session = {
    id: summary.id,
    workDir: summary.workDir,
    summary,
    setApprovalHandler(handler: ApprovalHandler | undefined) {
      approvalHandler = handler;
      if (handler !== undefined) handlerInstallations.approval += 1;
    },
    setQuestionHandler(handler: QuestionHandler | undefined) {
      questionHandler = handler;
      if (handler !== undefined) handlerInstallations.question += 1;
    },
    onEvent(listener: (event: Event) => void) {
      subscriptions += 1;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async prompt(input: string | PromptInput) {
      promptInputs.push(input);
      if (nextPromptError !== undefined) {
        const error = nextPromptError;
        nextPromptError = undefined;
        throw error;
      }
    },
    async steer(input: string | PromptInput) {
      steerInputs.push(input);
    },
    async cancel() {
      cancellations += 1;
    },
    async cancelCompaction() {
      compactionCancellations += 1;
    },
    async getStatus() {
      return {
        thinkingEffort: "off",
        permission,
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 128_000,
        contextUsage: 0,
      };
    },
    async setPermission(mode: PermissionMode) {
      permission = mode;
      setPermissions.push(mode);
    },
    async updateMetadata(patch: JsonObject) {
      if (nextMetadataError !== undefined) {
        const error = nextMetadataError;
        nextMetadataError = undefined;
        throw error;
      }
      metadataUpdates.push(patch);
    },
    async close() {
      closes += 1;
    },
  } as unknown as Session;

  return {
    session,
    promptInputs,
    steerInputs,
    handlerInstallations,
    metadataUpdates,
    setPermissions,
    subscriptionCount: () => subscriptions,
    cancelCount: () => cancellations,
    cancelCompactionCount: () => compactionCancellations,
    closeCount: () => closes,
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    rejectNextPrompt(error) {
      nextPromptError = error;
    },
    rejectNextMetadataUpdate(error) {
      nextMetadataError = error;
    },
    async requestApproval(request) {
      if (approvalHandler === undefined) throw new Error("Approval handler is unavailable");
      return approvalHandler(request);
    },
    async requestQuestion(request) {
      if (questionHandler === undefined) throw new Error("Question handler is unavailable");
      return questionHandler(request);
    },
  };
}

function createRuntime(legacyApproval = DEFAULT_LEGACY_APPROVAL) {
  const sdk = createFakeSession();
  const broadcasts: BroadcastRecord[] = [];
  const baselines: BaselineRecord[] = [];
  const runtime = new SessionRuntime({
    session: sdk.session,
    legacyApproval,
    broadcast: (event, data, webviewId) => broadcasts.push({ event, data, webviewId }),
    captureBaseline: (session, filePath, webviewIds) => {
      baselines.push({ session, filePath, webviewIds });
    },
    log: () => undefined,
  });
  runtime.subscribe("view-1");
  return { runtime, sdk, broadcasts, baselines };
}

function streamData(records: readonly BroadcastRecord[]): unknown[] {
  return records.filter((record) => record.event === Events.StreamEvent).map((record) => record.data);
}

function turnStarted(turnId = 7): Event {
  return {
    type: "turn.started",
    sessionId: "session-1",
    agentId: "main",
    turnId,
    origin: { kind: "user" },
  };
}

function turnEnded(
  reason: "completed" | "cancelled" | "failed",
  error?: Extract<Event, { type: "turn.ended" }>["error"],
  turnId = 7,
): Event {
  return {
    type: "turn.ended",
    sessionId: "session-1",
    agentId: "main",
    turnId,
    reason,
    error,
  };
}

describe("session runtime (adapts one SDK session for subscribed Webviews)", () => {
  it("announces the current context usage to a subscribed Webview", async () => {
    const { runtime, broadcasts } = createRuntime();

    await runtime.announceStatus("view-1");

    expect(streamData(broadcasts)).toContainEqual({
      type: "StatusUpdate",
      payload: {
        thinking_effort: "off",
        plan_mode: false,
        context_usage: 0,
      },
      _sessionId: "session-1",
    });
  });

  it("renders a host-only command without making it a forkable core turn", () => {
    const { runtime, broadcasts } = createRuntime();

    runtime.beginHostAction("/clear");
    runtime.emitHostText("The context has been cleared.");
    runtime.completeHostAction();

    expect(streamData(broadcasts)).toEqual([
      {
        type: "TurnBegin",
        payload: { user_input: "/clear", forkable: false },
        _sessionId: "session-1",
      },
      { type: "StepBegin", payload: { n: 1 }, _sessionId: "session-1" },
      {
        type: "ContentPart",
        payload: { type: "text", text: "The context has been cleared." },
        _sessionId: "session-1",
      },
      {
        type: "stream_complete",
        result: { status: "finished" },
        _sessionId: "session-1",
      },
    ]);
  });

  it("cancels a long-running host action and ignores its late completion", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const actionId = runtime.beginHostAction("/init");

    await runtime.cancel();
    runtime.emitHostText("AGENTS.md has been generated.", actionId);
    runtime.completeHostAction("finished", actionId);

    expect(sdk.cancelCount()).toBe(1);
    expect(sdk.cancelCompactionCount()).toBe(1);
    expect(streamData(broadcasts)).toContainEqual({
      type: "stream_complete",
      result: { status: "cancelled" },
      _sessionId: "session-1",
    });
    expect(JSON.stringify(streamData(broadcasts))).not.toContain("has been generated");
  });

  it("does not let a cancelled action finish a newer host command", async () => {
    const { runtime, broadcasts } = createRuntime();
    const initAction = runtime.beginHostAction("/init");
    await runtime.cancel();
    const clearAction = runtime.beginHostAction("/clear");

    runtime.emitHostText("late init result", initAction);
    runtime.completeHostAction("finished", initAction);

    expect(runtime.isBusy).toBe(true);
    runtime.emitHostText("The context has been cleared.", clearAction);
    runtime.completeHostAction("finished", clearAction);
    expect(runtime.isBusy).toBe(false);
    expect(JSON.stringify(streamData(broadcasts))).not.toContain("late init result");
  });

  it("waits for the cancelled turn to settle before running an exclusive operation", async () => {
    const { runtime, sdk } = createRuntime();
    const prompt = runtime.prompt("keep working");
    sdk.emit(turnStarted());
    let operationStarted = false;

    const operation = runtime.runExclusiveAfterCancelling(async () => {
      operationStarted = true;
      return "forked";
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(sdk.cancelCount()).toBe(1);
    expect(operationStarted).toBe(false);
    expect(runtime.isBusy).toBe(true);

    sdk.emit(turnEnded("cancelled"));

    await expect(prompt).resolves.toEqual({ status: "cancelled" });
    await expect(operation).resolves.toBe("forked");
    expect(operationStarted).toBe(true);
    expect(runtime.isBusy).toBe(false);
  });

  it("reports a turn that no prompt started as running until it ends", () => {
    const { runtime, sdk, broadcasts } = createRuntime();

    sdk.emit(turnStarted());

    expect(runtime.isBusy).toBe(true);
    expect(streamData(broadcasts)).toEqual([
      { type: "TurnContinue", payload: {}, _sessionId: "session-1" },
    ]);

    sdk.emit(turnEnded("completed"));

    expect(runtime.isBusy).toBe(false);
    expect(streamData(broadcasts).at(-1)).toEqual({
      type: "stream_complete",
      result: { status: "finished" },
      _sessionId: "session-1",
    });
  });

  it("gives a prompt sent during such a turn its own message and result", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    sdk.emit(turnStarted(7));

    const prompt = runtime.prompt("And then this");
    sdk.emit(turnEnded("failed", undefined, 7));
    sdk.emit(turnStarted(8));
    sdk.emit(turnEnded("completed", undefined, 8));

    await expect(prompt).resolves.toEqual({ status: "finished" });
    expect(streamData(broadcasts)).toContainEqual({
      type: "TurnBegin",
      payload: { user_input: "And then this", turnIndex: 8 },
      _sessionId: "session-1",
    });
  });

  it("keeps such a turn running after an error in the middle of it", () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    sdk.emit(turnStarted());

    sdk.emit({
      type: "error",
      sessionId: "session-1",
      agentId: "main",
      code: "mcp.startup_failed",
      message: "A server did not start.",
    } as Event);

    expect(runtime.isBusy).toBe(true);
    expect(streamData(broadcasts).at(-1)).toMatchObject({ type: "error", phase: "runtime", terminal: false });
  });

  it("keeps a public turn action attached to its original slash input", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();

    const result = runtime.runTurnAction("/skill:review carefully", async () => {
      sdk.emit(turnStarted());
      sdk.emit(turnEnded("completed"));
    });

    await expect(result).resolves.toEqual({ status: "finished" });
    expect(streamData(broadcasts)).toContainEqual({
      type: "TurnBegin",
      payload: { user_input: "/skill:review carefully", turnIndex: 7 },
      _sessionId: "session-1",
    });
  });

  it("converts legacy media keys when a prompt crosses the SDK boundary", async () => {
    const { runtime, sdk } = createRuntime();
    const completion = runtime.prompt([
      { type: "text", text: "Describe these files" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AA", id: "image-1" } },
      { type: "video_url", video_url: { url: "file:///workspace/demo.mp4", id: "video-1" } },
    ]);

    sdk.emit(turnStarted());
    sdk.emit(turnEnded("completed"));
    await completion;

    expect(sdk.promptInputs).toEqual([
      [
        { type: "text", text: "Describe these files" },
        { type: "image_url", imageUrl: { url: "data:image/png;base64,AA", id: "image-1" } },
        { type: "video_url", videoUrl: { url: "file:///workspace/demo.mp4", id: "video-1" } },
      ],
    ]);
  });

  it("broadcasts assistant text when the SDK streams a text delta", () => {
    const { sdk, broadcasts } = createRuntime();

    sdk.emit({
      type: "assistant.delta",
      sessionId: "session-1",
      agentId: "main",
      turnId: 7,
      delta: "Implemented",
    });

    expect(streamData(broadcasts)).toContainEqual({
      type: "ContentPart",
      payload: { type: "text", text: "Implemented" },
      _sessionId: "session-1",
    });
  });

  it("broadcasts model thinking when the SDK streams a thinking delta", () => {
    const { sdk, broadcasts } = createRuntime();

    sdk.emit({
      type: "thinking.delta",
      sessionId: "session-1",
      agentId: "main",
      turnId: 7,
      delta: "Checking the edge case",
    });

    expect(streamData(broadcasts)).toContainEqual({
      type: "ContentPart",
      payload: { type: "think", think: "Checking the edge case" },
      _sessionId: "session-1",
    });
  });

  it("broadcasts a legacy tool call when an SDK tool starts", () => {
    const { sdk, broadcasts } = createRuntime();

    sdk.emit({
      type: "tool.call.started",
      sessionId: "session-1",
      agentId: "main",
      origin: "loop",
      turnId: 7,
      toolCallId: "tool-1",
      name: "Read",
      args: { path: "src/index.ts" },
    });

    expect(streamData(broadcasts)).toContainEqual({
      type: "ToolCall",
      payload: {
        type: "function",
        id: "tool-1",
        function: { name: "ReadFile", arguments: '{"path":"src/index.ts"}' },
      },
      _sessionId: "session-1",
    });
  });

  it.each([
    ["completed", "finished"],
    ["cancelled", "cancelled"],
  ] as const)(
    "emits one stream completion when a turn ends as %s",
    async (reason, expectedStatus) => {
      const { runtime, sdk, broadcasts } = createRuntime();
      const completion = runtime.prompt("hello");
      sdk.emit(turnStarted());

      sdk.emit(turnEnded(reason));
      sdk.emit(turnEnded(reason));

      await expect(completion).resolves.toEqual({ status: expectedStatus });
      expect(
        streamData(broadcasts).filter(
          (event) =>
            typeof event === "object" &&
            event !== null &&
            "type" in event &&
            event.type === "stream_complete",
        ),
      ).toEqual([
        {
          type: "stream_complete",
          result: { status: expectedStatus },
          _sessionId: "session-1",
        },
      ]);
    },
  );

  it("emits one error when a failed turn terminal is repeated", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const completion = runtime.prompt("hello");
    const error = {
      code: "provider.api_error" as const,
      message: "Provider rejected the request",
      retryable: true,
    };
    sdk.emit(turnStarted());

    sdk.emit(turnEnded("failed", error));
    sdk.emit(turnEnded("failed", error));

    await expect(completion).resolves.toEqual({ status: "failed" });
    expect(
      streamData(broadcasts).filter(
        (event) =>
          typeof event === "object" && event !== null && "type" in event && event.type === "error",
      ),
    ).toHaveLength(1);
  });

  it("suppresses the trailing SDK error when a failed terminal already reported the same error", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const completion = runtime.prompt("hello");
    const error = {
      code: "provider.api_error" as const,
      message: "Provider rejected the request",
      retryable: true,
    };
    sdk.emit(turnStarted());

    sdk.emit(turnEnded("failed", error));
    sdk.emit({
      type: "error",
      sessionId: "session-1",
      agentId: "main",
      ...error,
    });

    await completion;
    expect(
      streamData(broadcasts).filter(
        (event) =>
          typeof event === "object" && event !== null && "type" in event && event.type === "error",
      ),
    ).toHaveLength(1);
  });

  it("reports a preflight error when SDK prompt setup throws before turn start", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    sdk.rejectNextPrompt(new Error("Unable to initialize provider"));

    await expect(runtime.prompt("hello")).resolves.toEqual({ status: "failed" });

    expect(streamData(broadcasts)).toContainEqual({
      type: "error",
      code: "internal",
      message: "Internal error occurred.",
      detail: "Unable to initialize provider",
      phase: "preflight",
      _sessionId: "session-1",
    });
  });

  it("requests SDK cancellation when the active response is stopped", async () => {
    const { runtime, sdk } = createRuntime();
    void runtime.prompt("hello");

    await runtime.cancel();

    expect(sdk.cancelCount()).toBe(1);
  });

  it("still reaches the SDK cancel when the host lost track of active work", async () => {
    const { runtime, sdk } = createRuntime();

    await runtime.cancel();

    expect(sdk.cancelCount()).toBe(1);
  });

  it("converts legacy media keys when steering an active response", async () => {
    const { runtime, sdk } = createRuntime();
    void runtime.prompt("hello");

    await runtime.steer([
      { type: "text", text: "Use this instead" },
      { type: "image_url", image_url: { url: "file:///workspace/new.png" } },
    ]);

    expect(sdk.steerInputs).toEqual([
      [
        { type: "text", text: "Use this instead" },
        { type: "image_url", imageUrl: { url: "file:///workspace/new.png" } },
      ],
    ]);
  });

  it("echoes a successful steer into the subscribed Webview", async () => {
    const { runtime, broadcasts } = createRuntime();
    runtime.subscribe("view-a");

    await runtime.steer("Use this instead");

    expect(streamData(broadcasts)).toContainEqual({
      type: "SteerInput",
      payload: { user_input: "Use this instead" },
      _sessionId: "session-1",
    });
  });

  it.each([
    ["approve", { decision: "approved" }],
    ["approve_for_session", { decision: "approved", scope: "session" }],
    ["reject", { decision: "rejected" }],
  ] as const)("resolves SDK approval when the Webview responds with %s", async (response, expected) => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const pending = sdk.requestApproval({
      toolCallId: "tool-1",
      toolName: "Bash",
      action: "Run command",
      display: { kind: "command", command: "pnpm test" },
    });
    const request = streamData(broadcasts).find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "ApprovalRequest",
    ) as { payload: { id: string } };

    expect(runtime.respondApproval(request.payload.id, response)).toBe(true);
    await expect(pending).resolves.toEqual(expected);
  });

  it.each([
    ["approve", { selectedLabel: "Safe" }, { decision: "approved", selectedLabel: "Safe" }],
    ["reject", { selectedLabel: "Revise", feedback: "  Add a rollback step  " }, { decision: "rejected", selectedLabel: "Revise", feedback: "Add a rollback step" }],
    ["reject", { selectedLabel: "Reject and Exit" }, { decision: "rejected", selectedLabel: "Reject and Exit" }],
  ] as const)("forwards the plan review choice when the Webview responds with %s %j", async (response, detail, expected) => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const pending = sdk.requestApproval({
      toolCallId: "plan-1",
      toolName: "ExitPlanMode",
      action: "Review plan",
      display: { kind: "plan_review", plan: "# Ship it", options: [{ label: "Fast", description: "" }, { label: "Safe", description: "" }] },
    });
    const request = streamData(broadcasts).find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "ApprovalRequest",
    ) as { payload: { id: string; display: unknown } };

    expect(request.payload.display).toEqual([{
      type: "plan",
      plan: "# Ship it",
      options: [{ label: "Fast", description: "" }, { label: "Safe", description: "" }],
    }]);
    expect(runtime.respondApproval(request.payload.id, response, detail)).toBe(true);
    await expect(pending).resolves.toStrictEqual(expected);
  });

  it("withdraws a resolved approval from the Webview and ignores a late answer", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const withdrawal = new AbortController();
    const pending = sdk.requestApproval({
      toolCallId: "tool-1",
      toolName: "Bash",
      action: "Run command",
      display: { kind: "command", command: "pnpm test" },
      signal: withdrawal.signal,
    });
    const { payload: { id } } = streamData(broadcasts).at(-1) as { payload: { id: string } };
    const answer = { decision: "approved", scope: "session" };
    withdrawal.abort(answer);

    expect(streamData(broadcasts).at(-1)).toMatchObject({ type: "ApprovalWithdrawn", payload: { id } });
    expect(runtime.respondApproval(id, "reject")).toBe(false);
    await expect(pending).resolves.toEqual(answer);
  });

  it("forwards SDK approval requests to the Webview in legacy yolo mode", async () => {
    const { runtime, sdk, broadcasts } = createRuntime({ yolo: true, afk: false });
    const pending = sdk.requestApproval({
      toolCallId: "tool-yolo",
      toolName: "Bash",
      action: "Run command",
      display: { kind: "command", command: "pnpm test" },
    });
    const request = streamData(broadcasts).find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "ApprovalRequest",
    ) as { payload: { id: string } };

    expect(runtime.respondApproval(request.payload.id, "approve")).toBe(true);
    await expect(pending).resolves.toEqual({ decision: "approved" });
  });

  it("restores core permission when a legacy flag cannot be persisted", async () => {
    const { runtime, sdk } = createRuntime();
    sdk.rejectNextMetadataUpdate(new Error("state is read-only"));

    await expect(runtime.toggleLegacyApproval("afk")).rejects.toThrow("state is read-only");

    expect(sdk.setPermissions).toEqual(["auto", "manual"]);
    expect(runtime.legacyApprovalFlags).toEqual({ yolo: false, afk: false });
  });

  it("resolves an SDK question when the Webview submits answers", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    const pending = sdk.requestQuestion({
      toolCallId: "question-1",
      questions: [
        {
          question: "Choose a target",
          header: "Target",
          options: [{ label: "Tests", description: "Run focused tests" }],
          multiSelect: false,
        },
      ],
    });
    const request = streamData(broadcasts).find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "QuestionRequest",
    ) as { payload: { id: string } };

    expect(runtime.respondQuestion(request.payload.id, { "Choose a target": "Tests" })).toBe(true);
    await expect(pending).resolves.toEqual({ answers: { "Choose a target": "Tests" } });
  });

  it("keeps SDK questions interactive in legacy yolo mode", async () => {
    const { runtime, sdk, broadcasts } = createRuntime({ yolo: true, afk: false });
    const pending = sdk.requestQuestion({
      toolCallId: "question-yolo",
      questions: [
        {
          question: "Continue?",
          options: [{ label: "Yes" }],
          multiSelect: false,
        },
      ],
    });
    const request = streamData(broadcasts).find(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "QuestionRequest",
    ) as { payload: { id: string } };

    expect(runtime.respondQuestion(request.payload.id, { "Continue?": "Yes" })).toBe(true);
    await expect(pending).resolves.toEqual({ answers: { "Continue?": "Yes" } });
  });

  it("cancels a pending SDK approval when the session closes", async () => {
    const { runtime, sdk } = createRuntime();
    const pending = sdk.requestApproval({
      toolCallId: "tool-1",
      toolName: "Bash",
      action: "Run command",
      display: { kind: "command", command: "pnpm test" },
    });

    await runtime.close();

    await expect(pending).resolves.toEqual({
      decision: "cancelled",
      feedback: "Session closed",
    });
  });

  it("cancels a pending SDK question when the session closes", async () => {
    const { runtime, sdk } = createRuntime();
    const pending = sdk.requestQuestion({
      questions: [
        { question: "Continue?", options: [{ label: "Yes" }], multiSelect: false },
      ],
    });

    await runtime.close();

    await expect(pending).resolves.toBeNull();
  });

  it("fans out one SDK subscription to every Webview attached to the session", () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    runtime.subscribe("view-2");

    sdk.emit({
      type: "assistant.delta",
      sessionId: "session-1",
      agentId: "main",
      turnId: 7,
      delta: "Shared update",
    });

    expect(sdk.subscriptionCount()).toBe(1);
    expect(sdk.handlerInstallations).toEqual({ approval: 1, question: 1 });
    expect(broadcasts.map((record) => record.webviewId)).toEqual(["view-1", "view-2"]);
  });

  it.each(["Write", "Edit"] as const)(
    "captures the original file when %s starts with a path",
    (name) => {
      const { sdk, baselines } = createRuntime();

      sdk.emit({
        type: "tool.call.started",
        sessionId: "session-1",
        agentId: "main",
        origin: "loop",
        turnId: 7,
        toolCallId: "tool-1",
        name,
        args: { path: "src/index.ts" },
      });

      expect(baselines).toEqual([
        {
          session: {
            id: "session-1",
            workDir: "/workspace",
            metadata: { source: "vscode-test" },
          },
          filePath: "src/index.ts",
          webviewIds: ["view-1"],
        },
      ]);
    },
  );

  it.each([
    ["Read", { path: "src/index.ts" }],
    ["Write", {}],
    ["Edit", { path: "" }],
  ] as const)("does not capture a baseline when %s receives non-write input %#", (name, args) => {
    const { sdk, baselines } = createRuntime();

    sdk.emit({
      type: "tool.call.started",
      sessionId: "session-1",
      agentId: "main",
      origin: "loop",
      turnId: 7,
      toolCallId: "tool-1",
      name,
      args,
    });

    expect(baselines).toEqual([]);
  });

  it("passes the visible variant path when the default skill is filtered out", async () => {
    const activateSkill = vi.fn<(name: string, args?: string, options?: { path?: string }) => Promise<void>>();
    const runtime = {
      session: {
        listSkills: vi.fn(async () => [
          { name: "review", type: "prompt", path: "/work/A/review/SKILL.md", scopes: ["web"] },
          { name: "review", type: "prompt", path: "/work/B/review/SKILL.md" },
        ]),
        activateSkill,
      },
      runTurnAction: vi.fn(async (_raw: string, action: () => Promise<void>) => {
        await action();
        return { status: "finished" };
      }),
    } as unknown as SessionRuntime;

    const done = await runHostSlashCommand(
      runtime,
      { name: "skill:review", args: "", raw: "/skill:review" },
      {} as HandlerContext,
    );

    expect(done).toBe(true);
    expect(activateSkill).toHaveBeenCalledWith("review", undefined, { path: "/work/B/review/SKILL.md" });
  });

  it("prefers the exact-case visible variant when activating a skill", async () => {
    const activateSkill = vi.fn<(name: string, args?: string, options?: { path?: string }) => Promise<void>>();
    const runtime = {
      session: {
        listSkills: vi.fn(async () => [
          { name: "Review", type: "prompt", path: "/work/A/review/SKILL.md" },
          { name: "review", type: "prompt", path: "/work/B/review/SKILL.md" },
        ]),
        activateSkill,
      },
      runTurnAction: vi.fn(async (_raw: string, action: () => Promise<void>) => {
        await action();
        return { status: "finished" };
      }),
    } as unknown as SessionRuntime;

    await runHostSlashCommand(
      runtime,
      { name: "skill:review", args: "", raw: "/skill:review" },
      {} as HandlerContext,
    );

    expect(activateSkill).toHaveBeenCalledWith("review", undefined, { path: "/work/B/review/SKILL.md" });
  });
});

const STALE_IDLE_MS = 300_000;

function backgroundTaskTerminated(): Event {
  return {
    type: "background.task.terminated",
    sessionId: "session-1",
    agentId: "main",
    info: {
      kind: "process",
      taskId: "bg-1",
      description: "Run build",
      status: "completed",
      startedAt: 0,
      endedAt: 1,
      command: "pnpm build",
      pid: 101,
      exitCode: 0,
    },
  };
}

function cronFired(): Event {
  return {
    type: "cron.fired",
    sessionId: "session-1",
    agentId: "main",
    origin: {
      kind: "cron_job",
      jobId: "job-1",
      cron: "*/5 * * * *",
      recurring: true,
      coalescedCount: 1,
      stale: false,
    },
    prompt: "check status",
  };
}

function findRequestId(broadcasts: readonly BroadcastRecord[], type: string): string {
  const event = streamData(broadcasts).find(
    (item) => typeof item === "object" && item !== null && "type" in item && item.type === type,
  ) as { payload: { id: string } } | undefined;
  if (event === undefined) throw new Error(`Expected a ${type} broadcast`);
  return event.payload.id;
}

function streamEventCount(broadcasts: readonly BroadcastRecord[]): number {
  return streamData(broadcasts).length;
}

describe("session runtime (reclaims stalled turns)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startStalledTurn(turnId = 7) {
    const rig = createRuntime();
    const first = rig.runtime.prompt("hello");
    rig.sdk.emit(turnStarted(turnId));
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS + 1);
    return { ...rig, first };
  }

  it("reclaims a silent turn that only background events keep producing and tags its failed end", async () => {
    const rig = createRuntime();
    const first = rig.runtime.prompt("hello");
    rig.sdk.emit(turnStarted(7));
    rig.sdk.emit({
      type: "subagent.spawned",
      sessionId: "session-1",
      agentId: "main",
      subagentId: "background-agent",
      subagentName: "Explore",
      parentToolCallId: "tool-1",
      runInBackground: true,
    });
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS - 60_000);
    for (const event of [
      cronFired(),
      backgroundTaskTerminated(),
      { type: "session.meta.updated", sessionId: "session-1", agentId: "main", title: "Renamed" } as Event,
      { type: "assistant.delta", sessionId: "session-1", agentId: "background-agent", turnId: 41, delta: "still running" } as Event,
    ]) {
      rig.sdk.emit(event);
    }
    await vi.advanceTimersByTimeAsync(60_001);

    const retry = rig.runtime.prompt("retry");
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.sdk.promptInputs).toEqual(["hello"]);

    rig.sdk.emit(
      turnEnded("failed", { code: "provider.connection_error", message: "stream dropped", retryable: false }, 7),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(rig.sdk.promptInputs).toEqual(["hello", "retry"]);
    expect(streamData(rig.broadcasts)).toContainEqual(
      expect.objectContaining({ type: "error", code: "provider.connection_error", _reclaimed: true }),
    );

    rig.sdk.emit(turnStarted(8));
    rig.sdk.emit(turnEnded("completed", undefined, 8));

    await expect(first).resolves.toEqual({ status: "failed" });
    await expect(retry).resolves.toEqual({ status: "finished" });
    expect(rig.runtime.isBusy).toBe(false);
  });

  it.each(["approval", "question"] as const)("does not reclaim a turn still waiting on a pending %s", async (kind) => {
    const { runtime, sdk, broadcasts } = await startStalledTurn();
    const pending = kind === "approval"
      ? sdk.requestApproval({
          toolCallId: "tool-1",
          toolName: "Bash",
          action: "Run command",
          display: { kind: "command", command: "pnpm test" },
        })
      : sdk.requestQuestion({
          toolCallId: "question-1",
          questions: [{ question: "Continue?", options: [{ label: "Yes" }], multiSelect: false }],
        });
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS);

    await expect(runtime.prompt("retry")).resolves.toEqual({ status: "failed" });
    expect(sdk.cancelCount()).toBe(0);
    expect(streamData(broadcasts).at(-1)).toMatchObject({ type: "error", terminal: false });

    if (kind === "approval") {
      runtime.respondApproval(findRequestId(broadcasts, "ApprovalRequest"), "approve");
    } else {
      runtime.respondQuestion(findRequestId(broadcasts, "QuestionRequest"), { "Continue?": "Yes" });
    }
    await pending;
    sdk.emit(turnEnded("completed"));
  });

  it("keeps a turn with foreground subagent progress until it goes quiet itself", async () => {
    const rig = createRuntime();
    const initial = rig.runtime.prompt("hello");
    rig.sdk.emit(turnStarted(7));
    rig.sdk.emit({
      type: "subagent.spawned",
      sessionId: "session-1",
      agentId: "main",
      subagentId: "worker-1",
      subagentName: "Explore",
      parentToolCallId: "tool-1",
      runInBackground: false,
    });
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS - 60_000);
    rig.sdk.emit({
      type: "assistant.delta",
      sessionId: "session-1",
      agentId: "worker-1",
      turnId: 41,
      delta: "inspecting",
    });
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS - 60_000);

    await expect(rig.runtime.prompt("too soon")).resolves.toEqual({ status: "failed" });
    expect(rig.sdk.cancelCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(60_001);
    const retry = rig.runtime.prompt("retry");
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.sdk.cancelCount()).toBe(1);

    rig.sdk.emit(turnEnded("cancelled", undefined, 7));
    await vi.advanceTimersByTimeAsync(0);
    rig.sdk.emit(turnStarted(8));
    rig.sdk.emit(turnEnded("completed", undefined, 8));

    await expect(initial).resolves.toEqual({ status: "cancelled" });
    await expect(retry).resolves.toEqual({ status: "finished" });
  });

  it.each([
    { action: "stop", interrupt: (target: SessionRuntime) => target.cancel(), expected: undefined },
    {
      action: "fork",
      interrupt: (target: SessionRuntime) => target.runExclusiveAfterCancelling(async () => "forked"),
      expected: "forked",
    },
  ])("does not submit the replacement when the user runs $action mid-reclaim", async ({ interrupt, expected }) => {
    const { runtime, sdk } = await startStalledTurn();

    const retry = runtime.prompt("retry");
    await vi.advanceTimersByTimeAsync(0);
    const exclusive = interrupt(runtime);
    await vi.advanceTimersByTimeAsync(0);

    sdk.emit(turnEnded("cancelled", undefined, 7));

    await expect(retry).resolves.toEqual({ status: "cancelled" });
    await expect(exclusive).resolves.toEqual(expected);
    expect(sdk.promptInputs).toEqual(["hello"]);
  });

  it("fences stale or unknown main-turn events during and after recovery", async () => {
    const { runtime, sdk, broadcasts } = await startStalledTurn();

    const retry = runtime.prompt("retry");
    await vi.advanceTimersByTimeAsync(0);
    sdk.emit(turnEnded("cancelled", undefined, 7));
    await vi.advanceTimersByTimeAsync(0);
    sdk.emit(turnStarted(8));
    const afterRecovery = streamEventCount(broadcasts);

    sdk.emit({ type: "assistant.delta", sessionId: "session-1", agentId: "main", turnId: 7, delta: "stale" });
    sdk.emit(turnStarted(9));
    sdk.emit(turnEnded("cancelled", undefined, 6));
    await vi.advanceTimersByTimeAsync(0);

    expect(streamEventCount(broadcasts)).toBe(afterRecovery);

    sdk.emit(turnEnded("completed", undefined, 8));
    await expect(retry).resolves.toEqual({ status: "finished" });
    const afterCompletion = streamEventCount(broadcasts);

    sdk.emit({ type: "assistant.delta", sessionId: "session-1", agentId: "main", turnId: 8, delta: "late" });
    expect(streamEventCount(broadcasts)).toBe(afterCompletion);
    expect(
      streamData(broadcasts).filter(
        (event) => typeof event === "object" && event !== null && "type" in event && event.type === "TurnBegin",
      ),
    ).toHaveLength(2);
    expect(runtime.isBusy).toBe(false);
  });

  it("keeps the session busy and does not submit when the stalled turn never ends", async () => {
    const { runtime, sdk, broadcasts, first } = await startStalledTurn();

    const retry = runtime.prompt("retry");
    await vi.advanceTimersByTimeAsync(10_001);

    await expect(retry).resolves.toEqual({ status: "failed" });
    expect(sdk.promptInputs).toEqual(["hello"]);
    expect(streamData(broadcasts).at(-1)).toMatchObject({ type: "error", terminal: false });
    expect(runtime.isBusy).toBe(true);

    sdk.emit(turnEnded("cancelled", undefined, 7));
    await expect(first).resolves.toEqual({ status: "cancelled" });
  });

  it("reclaims a stalled turn that no prompt started before submitting the next prompt", async () => {
    const { runtime, sdk, broadcasts } = createRuntime();
    sdk.emit(turnStarted(7));
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS + 1);

    const next = runtime.prompt("next");
    await vi.advanceTimersByTimeAsync(0);
    expect(sdk.cancelCount()).toBe(1);
    expect(sdk.promptInputs).toEqual([]);

    sdk.emit(turnEnded("cancelled", undefined, 7));
    await vi.advanceTimersByTimeAsync(0);
    sdk.emit(turnStarted(8));
    sdk.emit(turnEnded("completed", undefined, 8));

    await expect(next).resolves.toEqual({ status: "finished" });
    expect(sdk.promptInputs).toEqual(["next"]);
    expect(runtime.isBusy).toBe(false);
    expect(streamData(broadcasts)).toContainEqual(
      expect.objectContaining({ type: "stream_complete", result: { status: "cancelled" }, _reclaimed: true }),
    );
    expect(
      streamData(broadcasts).filter(
        (event) => typeof event === "object" && event !== null && "type" in event && event.type === "TurnContinue",
      ),
    ).toHaveLength(1);
  });

  it("does not reclaim a submission whose turn never started", async () => {
    const { runtime, sdk } = createRuntime();
    void runtime.prompt("hello");
    await vi.advanceTimersByTimeAsync(STALE_IDLE_MS + 1);

    await expect(runtime.prompt("retry")).resolves.toEqual({ status: "failed" });

    expect(sdk.cancelCount()).toBe(0);
    expect(sdk.promptInputs).toEqual(["hello"]);
  });
});
