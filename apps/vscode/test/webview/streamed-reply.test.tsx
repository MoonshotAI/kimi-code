import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComponentType } from "react";

const SESSION = "session-1";
const CONFIG = {
  yoloMode: false,
  autosave: true,
  useCtrlEnterToSend: false,
  enableNewConversationShortcut: false,
  showThinkingContent: true,
  showThinkingExpanded: false,
  version: "test",
};
const ANSWERS: Record<string, unknown> = {
  checkWorkspace: { hasWorkspace: true, path: "/workspace", workspaceRoot: "/workspace" },
  getExtensionConfig: CONFIG,
  getSlashCommands: [],
  checkLoginStatus: { loggedIn: false, siteBase: "https://example.com" },
  getModels: {
    models: [{ id: "m", name: "M", provider: "example", capabilities: [] }],
    defaultModel: "m",
    defaultThinking: false,
  },
  getInputHistory: [],
  getMCPServers: [],
  getKimiSessions: [],
  getProjectFiles: [],
  checkFilesExist: {},
};

interface Request {
  readonly id: string;
  readonly method: string;
  readonly params?: { readonly content?: unknown };
}

const requests: Request[] = [];
let App: ComponentType;

function deliver(message: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data: message }));
}

function stream(event: Record<string, unknown>): void {
  deliver({ event: "streamEvent", data: { ...event, _sessionId: SESSION } });
}

async function openPanel(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>,
  );
  await screen.findByRole("textbox");
}

async function arriveWhileBusy(events: ReadonlyArray<() => void>): Promise<void> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  for (const event of events) {
    event();
    await Promise.resolve();
    await Promise.resolve();
  }
}

beforeEach(async () => {
  requests.length = 0;
  vi.stubGlobal("ResizeObserver", class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal("acquireVsCodeApi", () => ({
    getState: () => undefined,
    setState: () => undefined,
    postMessage: (request: Request) => {
      requests.push(request);
      setTimeout(() => {
        if (request.method === "streamChat") return;
        deliver({ id: request.id, result: ANSWERS[request.method] ?? { ok: true } });
      }, 0);
    },
  }));
  vi.resetModules();
  App = (await import("../../webview-ui/src/App")).default;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function reply(pieces: readonly string[]): Array<() => void> {
  return [
    () => stream({ type: "session_start", sessionId: SESSION, model: "m" }),
    () => stream({ type: "TurnBegin", payload: { user_input: "Summarize the deploy." } }),
    () => stream({ type: "StepBegin", payload: { n: 1 } }),
    ...pieces.map((piece) => () => stream({ type: "ContentPart", payload: { type: "text", text: piece } })),
  ];
}

const FINISHED = (): void => stream({ type: "stream_complete", result: { status: "finished" } });

function words(count: number): string[] {
  return Array.from({ length: count }, (_, i) => ` w${i}`);
}

function ask(prompt: string): void {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: prompt } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
}

function prompts(): unknown[] {
  return requests.filter((request) => request.method === "streamChat").map((request) => request.params?.content);
}

describe("a reply that arrives faster than the panel can draw it", () => {
  it("shows every piece of the reply", async () => {
    const pieces = words(300);
    await openPanel();
    ask("Summarize the deploy.");

    await arriveWhileBusy([...reply(pieces), FINISHED]);

    await waitFor(() => expect(screen.queryByText("Processing…")).toBeNull());
    expect(document.body.textContent).toContain(pieces.join("").trim());
  });

  it.each(Array.from({ length: 16 }, (_, i) => 42 + i))("sends the queued message when a reply of %i pieces ends", async (count) => {
    await openPanel();
    ask("Summarize the deploy.");
    await arriveWhileBusy(reply(words(count)));
    ask("Now the rollback.");
    expect(prompts()).toEqual(["Summarize the deploy."]);

    await arriveWhileBusy([FINISHED]);

    await waitFor(() => expect(prompts()).toEqual(["Summarize the deploy.", "Now the rollback."]));
  });
});
