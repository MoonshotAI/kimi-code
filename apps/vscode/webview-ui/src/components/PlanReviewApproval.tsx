import { useState } from "react";
import { IconChevronDown, IconChevronUp, IconClipboardList } from "@tabler/icons-react";
import { useApprovalStore } from "@/stores";
import type { ApprovalRequest } from "@/stores";
import { cn } from "@/lib/utils";
import { PLAN_REJECT_AND_EXIT_LABEL, PLAN_REVISE_LABEL } from "@/lib/plan-review";
import { FileLink, Markdown } from "./Markdown";
import type { ApprovalResponse, ApprovalResponseDetail, PlanBlock } from "shared/legacy-sdk";

interface PlanReviewApprovalProps {
  request: ApprovalRequest;
  plan: PlanBlock;
}

interface PlanChoice {
  key: string;
  label: string;
  description?: string;
  run: () => void;
}

export function PlanReviewApproval({ request, plan }: PlanReviewApprovalProps) {
  const respondToRequest = useApprovalStore((state) => state.respondToRequest);
  const [expanded, setExpanded] = useState(false);
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(1);
  const options = plan.options ?? [];

  const respond = async (response: ApprovalResponse, detail?: ApprovalResponseDetail) => {
    setSubmitting(true);
    try {
      await respondToRequest(request.id, response, detail);
    } finally {
      setSubmitting(false);
    }
  };

  const approveChoices: PlanChoice[] = options.length > 0
    ? options.map((option) => ({
        key: `option:${option.label}`,
        label: option.label,
        description: option.description,
        run: () => void respond("approve", { selectedLabel: option.label }),
      }))
    : [{ key: "approve", label: "Approve plan", run: () => void respond("approve") }];

  const choices: PlanChoice[] = [
    ...approveChoices,
    { key: "revise", label: PLAN_REVISE_LABEL, run: () => setRevising(true) },
    {
      key: "reject-and-exit",
      label: PLAN_REJECT_AND_EXIT_LABEL,
      run: () => void respond("reject", { selectedLabel: PLAN_REJECT_AND_EXIT_LABEL }),
    },
  ];

  const submitFeedback = () => {
    void respond("reject", { selectedLabel: PLAN_REVISE_LABEL, feedback: feedback.trim() });
  };

  return (
    <div data-testid="plan-review-approval" className="mb-0.5 border border-blue-200 dark:border-blue-800 rounded-lg overflow-hidden bg-background flex flex-col shrink">
      <div className="p-2 space-y-2 flex-1 min-h-0 overflow-hidden flex flex-col">
        <div className="flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <IconClipboardList className="size-3.5 text-amber-600 dark:text-amber-400" />
            <span>Ready to build with this plan?</span>
          </div>
          <button
            type="button"
            aria-label={expanded ? "Collapse plan" : "Expand plan"}
            onClick={() => setExpanded(!expanded)}
            className="p-1 hover:bg-muted rounded transition-colors"
          >
            {expanded ? <IconChevronDown className="size-4 text-muted-foreground" /> : <IconChevronUp className="size-4 text-muted-foreground" />}
          </button>
        </div>

        {plan.path && (
          <div className="text-[11px] text-muted-foreground truncate shrink-0">
            <FileLink path={plan.path} display={plan.path} />
          </div>
        )}

        <div
          data-testid="plan-review-body"
          className={cn("overflow-y-auto rounded-md border border-border bg-muted/20 px-2.5 py-2", expanded ? "flex-1 min-h-0" : "max-h-[40vh]")}
        >
          <Markdown content={plan.plan} className="text-xs leading-relaxed text-foreground" />
        </div>

        <div className="text-xs text-muted-foreground shrink-0">{request.sender}</div>

        {revising ? (
          <div className="space-y-1.5 pt-1 shrink-0">
            <textarea
              autoFocus
              rows={3}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submitFeedback();
                }
                if (e.key === "Escape") setRevising(false);
              }}
              disabled={submitting}
              placeholder="What should change in the plan?"
              className="w-full resize-none px-2 py-1 rounded-md text-xs border border-border bg-background outline-none focus:border-blue-500 disabled:opacity-50"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setRevising(false)}
                disabled={submitting}
                className="px-2 py-1 rounded-md text-xs border border-border bg-background hover:bg-muted/50 disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitFeedback}
                disabled={submitting}
                className="px-2 py-1 rounded-md text-xs bg-blue-500 text-white disabled:opacity-50 cursor-pointer"
              >
                Send feedback
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5 pt-1 shrink-0">
            {choices.map((choice, idx) => {
              const highlighted = selectedIndex === idx + 1;
              return (
                <button
                  key={choice.key}
                  type="button"
                  onClick={choice.run}
                  onMouseEnter={() => setSelectedIndex(idx + 1)}
                  disabled={submitting}
                  className={cn(
                    "w-full text-left px-2 py-1 rounded-md text-xs transition-colors",
                    "border border-border cursor-pointer disabled:opacity-50",
                    highlighted ? "bg-blue-500 text-white border-blue-500" : "bg-background hover:bg-muted/50",
                  )}
                >
                  <span className={cn("mr-2", highlighted ? "text-blue-200" : "text-muted-foreground")}>{idx + 1}</span>
                  <span className="font-medium">{choice.label}</span>
                  {choice.description && <span className={cn("ml-2", highlighted ? "text-blue-200" : "text-muted-foreground")}>- {choice.description}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
