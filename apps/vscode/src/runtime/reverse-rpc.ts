import { randomUUID } from "node:crypto";

import { formatApprovalReviewTitle } from "@moonshot-ai/kimi-code-sdk/lite";
import type {
  ApprovalRequest,
  ApprovalResponse as CoreApprovalResponse,
  QuestionRequest,
  QuestionResult,
} from "@moonshot-ai/kimi-code-sdk";

import type {
  ApprovalResponse,
  ApprovalResponseDetail,
  QuestionRequest as LegacyQuestionRequest,
} from "../../shared/legacy-sdk";
import { describeToolDisplay, toLegacyDisplay } from "./tool-display";

export type ReverseRpcEvent =
  | { type: "ApprovalRequest"; payload: ReturnType<typeof approvalPayload> }
  | { type: "ApprovalWithdrawn"; payload: { id: string } }
  | { type: "QuestionRequest"; payload: LegacyQuestionRequest };

export class ReverseRpcController {
  private readonly approvals = new Map<string, (response: CoreApprovalResponse) => void>();
  private readonly questions = new Map<string, (result: QuestionResult) => void>();

  constructor(private readonly emit: (event: ReverseRpcEvent) => void) {}

  get hasPendingInteractions(): boolean {
    return this.approvals.size > 0 || this.questions.size > 0;
  }

  requestApproval(request: ApprovalRequest): Promise<CoreApprovalResponse> {
    const { signal } = request;
    if (signal?.aborted) return Promise.resolve(signal.reason as CoreApprovalResponse);
    const id = randomUUID();
    return new Promise((resolve) => {
      this.approvals.set(id, resolve);
      signal?.addEventListener("abort", () => {
        if (!this.approvals.delete(id)) return;
        resolve(signal.reason as CoreApprovalResponse);
        this.emit({ type: "ApprovalWithdrawn", payload: { id } });
      }, { once: true });
      this.emit({ type: "ApprovalRequest", payload: approvalPayload(id, request) });
    });
  }

  requestQuestion(request: QuestionRequest): Promise<QuestionResult> {
    const id = randomUUID();
    return new Promise((resolve) => {
      this.questions.set(id, resolve);
      this.emit({
        type: "QuestionRequest",
        payload: {
          id,
          tool_call_id: request.toolCallId ?? "",
          questions: request.questions.map((question) => ({
            question: question.question,
            header: question.header,
            options: question.options.map((option) => ({
              label: option.label,
              description: option.description,
            })),
            multi_select: question.multiSelect,
          })),
        },
      });
    });
  }

  respondApproval(id: string, response: ApprovalResponse, detail: ApprovalResponseDetail = {}): boolean {
    const resolve = this.approvals.get(id);
    if (!resolve) return false;
    this.approvals.delete(id);
    const selected = detail.selectedLabel === undefined || detail.selectedLabel.length === 0
      ? {}
      : { selectedLabel: detail.selectedLabel };
    if (response === "approve_for_session") {
      resolve({ decision: "approved", scope: "session" });
    } else if (response === "approve") {
      resolve({ decision: "approved", ...selected });
    } else {
      const feedback = detail.feedback?.trim() ?? "";
      resolve({ decision: "rejected", ...selected, ...(feedback.length > 0 ? { feedback } : {}) });
    }
    return true;
  }

  respondQuestion(id: string, answers: Record<string, string>): boolean {
    const resolve = this.questions.get(id);
    if (!resolve) return false;
    this.questions.delete(id);
    resolve({ answers });
    return true;
  }

  cancelAll(reason: string): void {
    for (const resolve of this.approvals.values()) {
      resolve({ decision: "cancelled", feedback: reason });
    }
    for (const resolve of this.questions.values()) {
      resolve(null);
    }
    this.approvals.clear();
    this.questions.clear();
  }
}

function approvalPayload(id: string, request: ApprovalRequest) {
  const review = request.approvalDetail;
  const detail = describeToolDisplay(request.display);
  const reviewSummary = review === undefined
    ? undefined
    : [formatApprovalReviewTitle(review), review.reason].filter(Boolean).join(': ');
  return {
    id,
    tool_call_id: request.toolCallId,
    sender: request.toolName,
    action: request.action,
    description: reviewSummary === undefined
      ? detail
      : detail.length > 0
        ? `${reviewSummary} — ${detail}`
        : reviewSummary,
    display: toLegacyDisplay(request.display),
  };
}
