import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DisplayBlock } from "shared/legacy-sdk";

const bridgeMock = vi.hoisted(() => ({
  respondApproval: vi.fn(async () => ({ ok: true })),
  checkFilesExist: vi.fn(async () => ({})),
  openFile: vi.fn(async () => undefined),
  getImageDataUri: vi.fn(async () => null),
}));

vi.mock("@/services", () => ({ bridge: bridgeMock, Events: {} }));

import { ApprovalDialog } from "@/components/ApprovalDialog";
import { useApprovalStore } from "@/stores/approval.store";
import { useChatStore } from "@/stores/chat.store";

const PLAN = [
  "# Ship the feature",
  "",
  "## Steps",
  "",
  "- Update **the parser**",
  "- Add tests",
  "",
  "```ts",
  "const ready = true;",
  "```",
].join("\n");

function showRequest(sender: string, description: string, display: DisplayBlock[]) {
  useApprovalStore.setState({
    pending: [{ id: "approval-1", tool_call_id: "tool-1", sender, action: "Review plan", description, display }],
  });
  return render(<ApprovalDialog />);
}

function showPlan(options?: { label: string; description: string }[]) {
  return showRequest("ExitPlanMode", PLAN, [{ type: "plan", plan: PLAN, path: "/workspace/plans/ship.md", ...(options ? { options } : {}) }]);
}

describe("ApprovalDialog", () => {
  beforeEach(() => {
    bridgeMock.respondApproval.mockClear();
    useApprovalStore.setState({ pending: [] });
  });

  it("removes a withdrawn request and shows the next approval without answering either", () => {
    showRequest("Bash", "First command", []);
    act(() => {
      const chat = useChatStore.getState();
      chat.processEvent({
        type: "ApprovalRequest",
        payload: { id: "approval-2", tool_call_id: "tool-2", sender: "Bash", action: "Run", description: "Next command", display: [] },
      });
      chat.processEvent({ type: "ApprovalWithdrawn", payload: { id: "approval-1" } });
    });

    expect(screen.queryByText("First command")).toBeNull();
    expect(screen.getByText("Next command")).toBeTruthy();
    expect(bridgeMock.respondApproval).not.toHaveBeenCalled();
  });

  it("renders a plan review as formatted Markdown instead of raw source", () => {
    const { container } = showPlan();
    const body = screen.getByTestId("plan-review-body");

    expect(within(body).getByRole("heading", { level: 1, name: "Ship the feature" })).toBeTruthy();
    expect(within(body).getByRole("heading", { level: 2, name: "Steps" })).toBeTruthy();
    expect(within(body).getAllByRole("listitem")).toHaveLength(2);
    expect(within(body).getByText("the parser").closest("strong")).not.toBeNull();
    expect(body.textContent).toContain("const ready = true;");
    expect(body.textContent).not.toContain("# Ship");
    expect(body.textContent).not.toContain("```");
    expect(container.querySelector(".font-mono")).toBeNull();
    expect(screen.getByText("/workspace/plans/ship.md")).toBeTruthy();
    expect(screen.queryByText("Yes, for this session")).toBeNull();
  });

  it("approves a plan without options", async () => {
    showPlan();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
    });

    expect(bridgeMock.respondApproval).toHaveBeenCalledWith("approval-1", "approve", undefined);
    expect(useApprovalStore.getState().pending).toHaveLength(0);
  });

  it("approves the selected plan option", async () => {
    showPlan([
      { label: "Fast path", description: "Skip the docs" },
      { label: "Safe path", description: "Write the docs" },
    ]);

    expect(screen.queryByRole("button", { name: /Approve plan/ })).toBeNull();
    expect(screen.getByText("- Skip the docs")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Safe path/ }));
    });

    expect(bridgeMock.respondApproval).toHaveBeenCalledWith("approval-1", "approve", { selectedLabel: "Safe path" });
  });

  it("sends revision feedback for a plan", async () => {
    showPlan();

    fireEvent.click(screen.getByRole("button", { name: /Revise/ }));
    fireEvent.change(screen.getByPlaceholderText("What should change in the plan?"), { target: { value: " Add a rollback step " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    });

    expect(bridgeMock.respondApproval).toHaveBeenCalledWith("approval-1", "reject", { selectedLabel: "Revise", feedback: "Add a rollback step" });
  });

  it("rejects a plan and exits plan mode", async () => {
    showPlan();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Reject and Exit/ }));
    });

    expect(bridgeMock.respondApproval).toHaveBeenCalledWith("approval-1", "reject", { selectedLabel: "Reject and Exit" });
  });

  it("keeps the monospace description and default choices for command approvals", async () => {
    const { container } = showRequest("Bash", "pnpm test -- --run", [{ type: "shell", language: "bash", command: "pnpm test -- --run" }]);

    const description = container.querySelector(".font-mono");
    expect(description?.textContent).toBe("pnpm test -- --run");
    expect(screen.queryByTestId("plan-review-approval")).toBeNull();
    expect(screen.getByText("Yes, for this session")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText("Yes, for this session"));
    });

    expect(bridgeMock.respondApproval).toHaveBeenCalledWith("approval-1", "approve_for_session", undefined);
  });
});
