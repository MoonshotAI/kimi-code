import { formatContentOutput } from "shared/legacy-sdk";
import type { DisplayBlock, PlanBlock, PlanOption, ToolReturnValue } from "shared/legacy-sdk";

export type PlanReviewState = "pending" | "approved" | "rejected" | "cancelled";

export interface PlanReviewView {
  plan?: string;
  path?: string;
  options: PlanOption[];
  state: PlanReviewState;
  selectedOption?: string;
  feedback?: string;
  output: string;
}

export const PLAN_REVIEW_STATE_LABELS: Record<PlanReviewState, string> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export const PLAN_REVISE_LABEL = "Revise";
export const PLAN_REJECT_AND_EXIT_LABEL = "Reject and Exit";

const PLAN_BODY_MARKERS = ["## Approved Plan:\n", "## Plan (auto-approved, not user-reviewed):\n"];
const PLAN_SAVED_TO = /^Plan saved to: (.+)$/m;
const SELECTED_APPROACH = /^Exited plan mode\. Selected approach: ([^\n]+)/;
const LEGACY_APPROVED_OPTION = /^User approved option "([^"]+)"\./;
const REJECTED_WITH_FEEDBACK = "User rejected the plan. Feedback:";
const REJECTED_PREFIXES = ["User rejected the plan.", "User requested revisions.", "Plan rejected by user."];
const DISMISSED_PREFIXES = ["Plan approval dismissed.", "Plan approval failed."];

export function isPlanBlock(block: DisplayBlock): block is PlanBlock {
  return block.type === "plan" && typeof block.plan === "string";
}

export function findPlanBlock(display: readonly DisplayBlock[] | undefined): PlanBlock | undefined {
  return display?.find(isPlanBlock);
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function planFromOutput(output: string): string | undefined {
  for (const marker of PLAN_BODY_MARKERS) {
    const index = output.indexOf(marker);
    if (index === -1) continue;
    const plan = output.slice(index + marker.length);
    if (plan.trim().length > 0) return plan;
  }
  return undefined;
}

function reviewFromOutput(output: string, isError: boolean): Pick<PlanReviewView, "state" | "selectedOption" | "feedback"> {
  if (output.startsWith(REJECTED_WITH_FEEDBACK)) {
    return { state: "rejected", feedback: nonBlank(output.slice(REJECTED_WITH_FEEDBACK.length)) };
  }
  if (REJECTED_PREFIXES.some((prefix) => output.startsWith(prefix))) return { state: "rejected" };
  if (DISMISSED_PREFIXES.some((prefix) => output.startsWith(prefix))) return { state: "cancelled" };
  const selected = SELECTED_APPROACH.exec(output) ?? LEGACY_APPROVED_OPTION.exec(output);
  if (selected !== null) return { state: "approved", selectedOption: nonBlank(selected[1]) };
  return { state: isError ? "cancelled" : "approved" };
}

export function resolvePlanReview(result: ToolReturnValue | undefined, pendingDisplay?: readonly DisplayBlock[]): PlanReviewView {
  const block = findPlanBlock(result?.display) ?? findPlanBlock(pendingDisplay);
  const output = result === undefined ? "" : formatContentOutput(result.output);
  const review = result === undefined ? { state: "pending" as const } : reviewFromOutput(output, result.is_error);
  return {
    plan: nonBlank(block?.plan) === undefined ? planFromOutput(output) : block?.plan,
    path: nonBlank(block?.path) ?? nonBlank(PLAN_SAVED_TO.exec(output)?.[1]),
    options: block?.options ?? [],
    output,
    ...review,
  };
}

export function planTitle(view: Pick<PlanReviewView, "plan" | "path">): string {
  const heading = view.plan?.match(/^#{1,6}\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading;
  return view.path?.split(/[\\/]/).pop() ?? "";
}
