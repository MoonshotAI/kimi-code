import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { slashPathOf } from "@moonshot-ai/testkit/fixtures";

import {
  createKimiHarness,
  type Event,
  type KimiHarness,
  type Session,
} from "@moonshot-ai/kimi-code-sdk";
import { afterEach, describe, expect, it } from "vitest";

import {
  call,
  held,
  httpError,
  reply,
  say,
  startFakeModel,
  type FakeModel,
  type Lane,
} from "@moonshot-ai/testkit/model";
import { Events } from "../shared/bridge";
import type { ToolCall, ToolResult } from "../shared/legacy-sdk";
import type { UIStreamEvent } from "../shared/types";
import { hydrateReplayAttachments, replaySessionToWebviewEvents } from "../src/runtime/replay-adapter";
import { SessionRuntime } from "../src/runtime/session-runtime";

const MODEL_ALIAS = "vscode-replay-test";

interface ReplayRig {
  readonly rootDir: string;
  readonly workDir: string;
  readonly harness: KimiHarness;
  readonly provider: FakeModel;
  readonly replies: Lane;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function createReplayRig(): Promise<ReplayRig> {
  const rootDir = await mkdtemp(join(tmpdir(), "kimi-vscode-replay-"));
  const homeDir = join(rootDir, "home");
  const workDir = join(rootDir, "workspace");
  await Promise.all([mkdir(homeDir), mkdir(workDir)]);
  const provider = await startFakeModel();
  const replies = provider.route("replay", () => true);
  const harness = createKimiHarness({
    homeDir,
    identity: { productName: "kimi-code-vscode", version: "test", platform: "kimi_code_vscode" },
  });
  await harness.setConfig({ ...{
    providers: {
      local: {
        type: "kimi",
        baseUrl: provider.baseUrl,
        apiKey: "sk-test",
      },
    },
    models: {
      [MODEL_ALIAS]: {
        provider: "local",
        model: "mock-model",
        maxContextSize: 128_000,
        capabilities: ["image_in"],
      },
    },
    defaultModel: MODEL_ALIAS,
  }, promptPrediction: { enabled: false } });
  cleanups.push(async () => {
    try {
      await harness.close();
    } finally {
      try {
        provider.verify();
      } finally {
        try {
          await provider.close();
        } finally {
          await removeTempDir(rootDir);
        }
      }
    }
  });
  return { rootDir, workDir, harness, provider, replies };
}

async function removeTempDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EBUSY" && code !== "EPERM") {
        throw error;
      }
      await delay(10);
    }
  }

  await rm(dir, { recursive: true, force: true });
}

async function runPrompt(session: Session, prompt: string): Promise<void> {
  const ended = waitForEvent(
    session,
    (event) => event.type === "turn.ended" && event.agentId === "main",
  );
  await session.prompt(prompt);
  await ended;
}

function waitForEvent(
  session: Session,
  predicate: (event: Event) => boolean,
): Promise<Event> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error("Timed out waiting for session event"));
    }, 5_000);
    const unsubscribe = session.onEvent((event) => {
      if (!predicate(event)) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(event);
    });
  });
}

function watchLive(session: Session): { runtime: SessionRuntime; streamed: unknown[] } {
  const streamed: unknown[] = [];
  const runtime = new SessionRuntime({
    session,
    legacyApproval: { yolo: true, afk: false },
    broadcast: (event, data) => {
      if (event === Events.StreamEvent) streamed.push(data);
    },
    captureBaseline: () => undefined,
    log: () => undefined,
  });
  runtime.subscribe("view-1");
  return { runtime, streamed };
}

function turnOutcomes(events: readonly unknown[]): unknown[] {
  return events.filter((event) => {
    const type = (event as UIStreamEvent).type;
    return type === "stream_complete" || type === "error";
  });
}

async function replayAfterResume(rig: ReplayRig, sessionId: string): Promise<UIStreamEvent[]> {
  const resumed = await rig.harness.resumeSession({ id: sessionId, includeSubagents: true });
  const state = resumed.getResumeState();
  if (state === undefined) throw new Error("Expected public resume state");
  return replaySessionToWebviewEvents(state, resumed.id);
}

function answersOf(events: readonly UIStreamEvent[]): unknown[] {
  return events.flatMap((event) =>
    event.type === "ContentPart" ? [(event.payload as { text?: string }).text] : [],
  );
}

describe("VS Code replay from a public Node SDK resume state", () => {
  it("restores the same inline error that the live failed turn showed", async () => {
    const rig = await createReplayRig();
    rig.replies.script(httpError(400, { message: "The example service refused this request." }));
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_failed_turn",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    const live = watchLive(session);

    await expect(live.runtime.prompt("Summarize the deploy.")).resolves.toEqual({ status: "failed" });
    await live.runtime.close();
    const restored = await replayAfterResume(rig, session.id);

    expect(turnOutcomes(live.streamed)).toEqual([
      expect.objectContaining({ type: "error", code: "provider.api_error", phase: "runtime" }),
    ]);
    expect(turnOutcomes(restored)).toEqual(turnOutcomes(live.streamed));
  });

  it("restores the same completion that the live stopped turn emitted", async () => {
    const rig = await createReplayRig();
    rig.replies.script(held("mid-reply", say(["Partial ", "answer"]), 1));
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_stopped_turn",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    const live = watchLive(session);

    const completion = live.runtime.prompt("Write a long answer.");
    await rig.provider.hold("mid-reply").reached();
    await live.runtime.cancel();
    await expect(completion).resolves.toEqual({ status: "cancelled" });
    await live.runtime.close();
    const restored = await replayAfterResume(rig, session.id);

    expect(turnOutcomes(live.streamed)).toEqual([
      { type: "stream_complete", result: { status: "cancelled" }, _sessionId: session.id },
    ]);
    expect(turnOutcomes(restored)).toEqual(turnOutcomes(live.streamed));
  });

  it("gives a chat that is already open every turn so far", async () => {
    const rig = await createReplayRig();
    rig.replies.script(say("First answer"), say("Second answer"));
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_open_chat",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });

    await runPrompt(session, "First question");
    expect(answersOf(await replayAfterResume(rig, session.id))).toEqual(["First answer"]);
    await runPrompt(session, "Second question");
    expect(answersOf(await replayAfterResume(rig, session.id))).toEqual(["First answer", "Second answer"]);
  });

  it("restores persisted file and todo displays", async () => {
    const rig = await createReplayRig();
    const filePath = join(rig.workDir, "sample.txt");
    const draftPath = join(rig.workDir, "draft.txt");
    await writeFile(filePath, "before\n", "utf8");
    await writeFile(draftPath, "unchanged\n", "utf8");
    rig.replies.script(
      reply(
        call(
          "Edit",
          { path: "sample.txt", old_string: "before", new_string: "after" },
          { id: "edit-call-1" },
        ),
        call(
          "Edit",
          { path: "draft.txt", old_string: "missing", new_string: "replacement" },
          { id: "edit-call-2" },
        ),
        call("Write", { path: "created.txt", content: "created content\n" }, { id: "write-call-1" }),
        call(
          "TodoList",
          { todos: [{ title: "Verify resume", status: "done" }] },
          { id: "todo-call-1" },
        ),
      ),
      say("Changes complete."),
    );
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_displays",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    await session.setPermission("yolo");
    await runPrompt(session, "Update the file and checklist");
    await session.close();

    const resumed = await rig.harness.resumeSession({
      id: session.id,
      includeSubagents: true,
    });
    const state = resumed.getResumeState();
    if (state === undefined) throw new Error("Expected public resume state");
    const events = replaySessionToWebviewEvents(state, resumed.id);

    await expect(readFile(filePath, "utf8")).resolves.toBe("after\n");
    await expect(readFile(draftPath, "utf8")).resolves.toBe("unchanged\n");
    const calls = events.flatMap((event) => event.type === "ToolCall" ? [event.payload as ToolCall] : []);
    const results = events.flatMap((event) => event.type === "ToolResult" ? [event.payload as ToolResult] : []);
    for (const { id, path, isError } of [
      { id: "edit-call-1", path: "sample.txt", isError: false },
      { id: "edit-call-2", path: "draft.txt", isError: true },
    ]) {
      const edits = calls.filter((call) => call.id === id);
      expect(edits, id).toHaveLength(1);
      expect(JSON.parse(edits[0]!.function.arguments ?? "{}"), id).toMatchObject({ path });
      expect(results.filter((result) => result.tool_call_id === id), id).toMatchObject([
        { return_value: { is_error: isError } },
      ]);
    }

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "ToolResult",
        payload: expect.objectContaining({
          tool_call_id: "write-call-1",
          return_value: expect.objectContaining({
            display: [{
              type: "diff",
              path: slashPathOf(join(rig.workDir, "created.txt")),
              old_text: "",
              new_text: "created content\n",
            }],
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "ToolResult",
        payload: expect.objectContaining({
          tool_call_id: "edit-call-1",
          return_value: expect.objectContaining({
            display: [{ type: "diff", path: slashPathOf(filePath), old_text: "before", new_text: "after" }],
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "ToolResult",
        payload: expect.objectContaining({
          tool_call_id: "todo-call-1",
          return_value: expect.objectContaining({
            display: [{
              type: "todo",
              items: [{ title: "Verify resume", status: "done" }],
            }],
          }),
        }),
      }),
    );
  });

  it("restores a child step under its original Agent tool call", async () => {
    const rig = await createReplayRig();
    const childAnswer = `Subagent restored evidence. ${"Detailed persisted finding. ".repeat(10)}`;
    rig.replies.script(
      call(
        "Agent",
        {
          prompt: "Inspect the workspace and report one finding.",
          description: "inspect workspace",
          subagent_type: "coder",
          run_in_background: false,
        },
        { id: "agent-call-1" },
      ),
      say(childAnswer),
      say("Parent received the finding."),
    );
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_subagent",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    await session.setPermission("yolo");
    await runPrompt(session, "Delegate this inspection");
    await session.close();

    const resumed = await rig.harness.resumeSession({
      id: session.id,
      includeSubagents: true,
    });
    const state = resumed.getResumeState();
    if (state === undefined) throw new Error("Expected public resume state");
    const events = replaySessionToWebviewEvents(state, resumed.id);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "SubagentEvent",
        payload: {
          parent_tool_call_id: "agent-call-1",
          event: { type: "StepBegin", payload: { n: 1 } },
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "SubagentEvent",
        payload: {
          parent_tool_call_id: "agent-call-1",
          event: { type: "ContentPart", payload: { type: "text", text: childAnswer } },
        },
      }),
    );
  });

  it("keeps a sent image out of wire.jsonl and restores it on resume", async () => {
    const rig = await createReplayRig();
    rig.replies.script(say("I see an image."));
    const session = await rig.harness.createSession({
      id: "ses_vscode_replay_image",
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    const encoded = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(8192, 7),
    ]).toString("base64");
    const live = watchLive(session);

    await expect(
      live.runtime.prompt([
        { type: "text", text: "What is this?" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${encoded}` } },
      ]),
    ).resolves.toEqual({ status: "finished" });
    await live.runtime.close();

    const wire = await readFile(
      join(session.summary!.sessionDir, "agents", "main", "wire.jsonl"),
      "utf-8",
    );
    expect(wire).not.toContain(encoded);
    expect(wire).toContain("kimi-file://f_attachment_");

    const resumed = await rig.harness.resumeSession({ id: session.id, includeSubagents: true });
    const state = resumed.getResumeState();
    if (state === undefined) throw new Error("Expected public resume state");
    const restored = await hydrateReplayAttachments(
      replaySessionToWebviewEvents(state, resumed.id),
      (fileId) => resumed.readAttachment(fileId),
    );

    expect(restored).toContainEqual(
      expect.objectContaining({
        type: "TurnBegin",
        payload: expect.objectContaining({
          user_input: [
            { type: "text", text: "What is this?" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${encoded}` } },
          ],
        }),
      }),
    );
  });
});
