import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DisplayBlock, ToolReturnValue } from "shared/legacy-sdk";

const bridgeMock = vi.hoisted(() => ({
  respondApproval: vi.fn(async () => ({ ok: true })),
  checkFilesExist: vi.fn(async () => ({})),
  openFile: vi.fn(async () => undefined),
  getImageDataUri: vi.fn(async () => null),
}));

vi.mock("@/services", () => ({ bridge: bridgeMock, Events: {} }));

import { ToolCallCard } from "@/components/ToolRenderers";
import { useApprovalStore } from "@/stores/approval.store";

const PLAN = "# Ship the feature\n\n- Update **the parser**\n- Add tests\n";
const PLAN_PATH = "/workspace/plans/ship.md";
const PLAN_DISPLAY: DisplayBlock[] = [{ type: "plan", plan: PLAN, path: PLAN_PATH }];
const CALL = { id: "plan-1", name: "ExitPlanMode", arguments: '{"options":[{"label":"Fast","description":"Skip docs"}]}' };

function result(output: string, display: DisplayBlock[] = PLAN_DISPLAY, isError = false): ToolReturnValue {
  return { is_error: isError, output, message: "", display };
}

function renderExpanded(value?: ToolReturnValue) {
  render(<ToolCallCard call={CALL} result={value} />);
  fireEvent.click(screen.getByRole("button", { name: /ExitPlanMode/ }));
  return screen.getByTestId("plan-tool");
}

describe("ExitPlanMode tool card", () => {
  beforeEach(() => {
    useApprovalStore.setState({ pending: [] });
  });

  it("shows the pending plan from the open approval request", () => {
    useApprovalStore.setState({
      pending: [{ id: "approval-1", tool_call_id: "plan-1", sender: "ExitPlanMode", action: "Review plan", description: PLAN, display: PLAN_DISPLAY }],
    });

    const card = renderExpanded();

    expect(screen.getByText("Pending review")).toBeTruthy();
    expect(screen.getAllByText("Ship the feature").length).toBeGreaterThan(0);
    expect(within(card).getByRole("heading", { level: 1, name: "Ship the feature" })).toBeTruthy();
    expect(card.textContent).not.toContain('"options"');
  });

  it("renders an approved plan with the selected approach as Markdown", () => {
    const card = renderExpanded(
      result(`Exited plan mode. Selected approach: Fast\nExecute ONLY the selected approach.\n\nPlan mode deactivated. All tools are now available.\nPlan saved to: ${PLAN_PATH}\n\n## Approved Plan:\n${PLAN}`),
    );

    expect(screen.getByText("Approved")).toBeTruthy();
    expect(within(card).getByText("the parser").closest("strong")).not.toBeNull();
    expect(within(card).getAllByRole("listitem")).toHaveLength(2);
    expect(within(card).getByText(PLAN_PATH)).toBeTruthy();
    expect(within(card).getByText("Selected").nextElementSibling?.textContent).toBe("Fast");
    expect(card.textContent).not.toContain("Exited plan mode");
  });

  it("shows revision feedback when the plan was rejected", () => {
    const card = renderExpanded(result("User rejected the plan. Feedback:\n\nAdd a rollback step"));

    expect(screen.getByText("Rejected")).toBeTruthy();
    expect(within(card).getByRole("heading", { level: 1, name: "Ship the feature" })).toBeTruthy();
    expect(within(card).getByText("Feedback").nextElementSibling?.textContent).toBe("Add a rollback step");
  });

  it("marks a plan rejected and exited", () => {
    renderExpanded(result("Plan rejected by user. Plan mode deactivated.", PLAN_DISPLAY, true));

    expect(screen.getByText("Rejected")).toBeTruthy();
  });

  it("restores the plan from the tool output when history has no plan display", () => {
    const card = renderExpanded(
      result(`Exited plan mode. Plan mode deactivated. All tools are now available.\nPlan saved to: ${PLAN_PATH}\n\n## Approved Plan:\n${PLAN}`, []),
    );

    expect(screen.getByText("Approved")).toBeTruthy();
    expect(within(card).getByRole("heading", { level: 1, name: "Ship the feature" })).toBeTruthy();
    expect(within(card).getByText(PLAN_PATH)).toBeTruthy();
  });

  it("shows the raw output of a failed call without a plan", () => {
    const card = renderExpanded(
      result("ExitPlanMode can only be called while plan mode is active.", [], true),
    );

    expect(screen.getByText("Cancelled")).toBeTruthy();
    expect(card.textContent).toContain("ExitPlanMode can only be called while plan mode is active.");
  });
});
