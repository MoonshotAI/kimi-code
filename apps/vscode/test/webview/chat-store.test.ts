import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  abortChat: vi.fn(),
  streamChat: vi.fn(),
  trackFiles: vi.fn(),
}));

vi.mock("@/services", () => ({ bridge, Events: {} }));
vi.mock("@/components/ui/sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn() },
}));

import type { UIStreamEvent } from "../../shared/types";
import { useChatStore } from "../../webview-ui/src/stores/chat.store";

const PROMPT = "Summarize the deploy.";

function turn(...outcome: UIStreamEvent[]): UIStreamEvent[] {
  return [
    { type: "TurnBegin", payload: { user_input: PROMPT, turnIndex: 0 } },
    { type: "StepBegin", payload: { n: 1 } },
    { type: "ContentPart", payload: { type: "text", text: "Partial summary" } },
    ...outcome,
  ];
}

const FAILED: UIStreamEvent = {
  type: "error",
  code: "provider.api_error",
  message: "Service temporarily unavailable.",
  detail: "The example service refused this request.",
  phase: "runtime",
};

beforeEach(() => {
  for (const mock of Object.values(bridge)) mock.mockReset();
  bridge.abortChat.mockResolvedValue({ aborted: true });
  bridge.streamChat.mockResolvedValue(undefined);
});

describe("chat store (restores a resumed session into the Webview)", () => {
  it("lets Retry resend the prompt of a restored failed last turn", async () => {
    const store = useChatStore.getState();
    await store.loadSession("session-1", turn(FAILED));

    expect(useChatStore.getState().messages.at(-1)?.inlineError).toEqual({
      code: "provider.api_error",
      message: "Service temporarily unavailable.",
      detail: "The example service refused this request.",
    });

    useChatStore.getState().retryLastMessage();

    expect(bridge.streamChat).toHaveBeenCalledWith(PROMPT, "", expect.anything(), false, "session-1");
    expect(useChatStore.getState()).toMatchObject({
      isStreaming: true,
      messages: [
        { role: "user", content: PROMPT },
        { role: "assistant", inlineError: undefined },
      ],
    });
  });

  it("leaves nothing to retry when the restored last turn completed", async () => {
    await useChatStore.getState().loadSession("session-1", turn({
      type: "stream_complete",
      result: { status: "finished" },
    }));

    useChatStore.getState().retryLastMessage();

    expect(useChatStore.getState().pendingInput).toBeNull();
    expect(bridge.streamChat).not.toHaveBeenCalled();
  });
});

const COMPLETE: UIStreamEvent = { type: "stream_complete", result: { status: "finished" } };
const CONTINUE: UIStreamEvent = { type: "TurnContinue", payload: {} };

describe("chat store (follows a turn that no message started)", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await useChatStore.getState().loadSession("session-1", turn(COMPLETE));
    bridge.abortChat.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("queues the next message and sends it when that turn ends", () => {
    const store = useChatStore.getState();

    store.processEvent(CONTINUE);
    store.sendMessage("Then deploy it.");

    expect(useChatStore.getState().queue.map((item) => item.content)).toEqual(["Then deploy it."]);
    expect(bridge.streamChat).not.toHaveBeenCalled();

    store.processEvent(COMPLETE);
    vi.advanceTimersByTime(50);

    expect(bridge.streamChat).toHaveBeenCalledTimes(1);
    expect(bridge.streamChat.mock.calls[0]?.[0]).toBe("Then deploy it.");
  });

  it("does not stop that turn when a message waits for it longer than the connection timeout", () => {
    const store = useChatStore.getState();

    store.sendMessage("Then deploy it.");
    store.processEvent(CONTINUE);
    vi.advanceTimersByTime(60_000);

    expect(bridge.abortChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().isStreaming).toBe(true);
  });
});

describe("chat store (holds queued follow-ups across a reclaimed turn)", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await useChatStore.getState().loadSession("session-1", turn(COMPLETE));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const RECLAIMED_OUTCOMES: Array<{ label: string; event: UIStreamEvent }> = [
    { label: "completion", event: { type: "stream_complete", result: { status: "cancelled" }, _reclaimed: true } },
    {
      label: "error",
      event: {
        type: "error",
        code: "provider.api_error",
        message: "Service temporarily unavailable.",
        detail: "The connection dropped.",
        phase: "runtime",
        _reclaimed: true,
      },
    },
  ];

  it.each(RECLAIMED_OUTCOMES)("keeps the queue on a reclaimed $label and drains it after the replacement turn", async ({ event }) => {
    useChatStore.getState().processEvent(CONTINUE);
    useChatStore.getState().sendMessage("Then deploy it.");

    useChatStore.getState().processEvent(event);
    vi.advanceTimersByTime(100);
    expect(bridge.streamChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().queue.map((item) => item.content)).toEqual(["Then deploy it."]);

    useChatStore.getState().processEvent(COMPLETE);
    vi.advanceTimersByTime(50);
    expect(bridge.streamChat).toHaveBeenCalledTimes(1);
    expect(bridge.streamChat.mock.calls[0]?.[0]).toBe("Then deploy it.");
  });
});
