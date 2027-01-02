import type {
  PermissionOption,
  RequestPermissionResponse,
  ToolCallContent,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk';
import {
  formatApprovalReviewTitle,
  type SessionApprovalRequest as ApprovalRequest,
  type SessionApprovalResponse as ApprovalResponse,
  type SessionApprovalResult as ApprovalResult,
} from '@moonshot-ai/agent-core-v2';

import { displayBlockToAcpContent } from './convert';
import { acpToolCallId, inferToolKind, stringifyArgs, toolCallLocations } from './events-map';

export const APPROVE_ONCE_OPTION_ID = 'approve_once';
export const APPROVE_ALWAYS_OPTION_ID = 'approve_always';
export const REJECT_OPTION_ID = 'reject';

export const PLAN_APPROVE_OPTION_ID = 'plan_approve';
export const PLAN_REVISE_OPTION_ID = 'plan_revise';
export const PLAN_REJECT_AND_EXIT_OPTION_ID = 'plan_reject_and_exit';

function planOptOptionId(i: number): string {
  return `plan_opt_${i}`;
}

const CANONICAL_OPTIONS: readonly PermissionOption[] = [
  { optionId: APPROVE_ONCE_OPTION_ID, name: 'Approve once', kind: 'allow_once' },
  {
    optionId: APPROVE_ALWAYS_OPTION_ID,
    name: 'Approve for this session',
    kind: 'allow_always',
  },
  { optionId: REJECT_OPTION_ID, name: 'Reject', kind: 'reject_once' },
];

export function approvalRequestToPermissionOptions(
  req: ApprovalRequest,
): readonly PermissionOption[] {
  if (req.display.kind !== 'plan_review') {
    return CANONICAL_OPTIONS;
  }
  const display = req.display;
  const approveOptions: PermissionOption[] =
    display.options !== undefined && display.options.length >= 2
      ? display.options.map((opt, i) => ({
          optionId: planOptOptionId(i),
          name: opt.label,
          kind: 'allow_once' as const,
        }))
      : [{ optionId: PLAN_APPROVE_OPTION_ID, name: 'Approve', kind: 'allow_once' as const }];
  return [
    ...approveOptions,
    { optionId: PLAN_REVISE_OPTION_ID, name: 'Revise', kind: 'reject_once' as const },
    {
      optionId: PLAN_REJECT_AND_EXIT_OPTION_ID,
      name: 'Reject and Exit',
      kind: 'reject_once' as const,
    },
  ];
}

export function permissionResponseToApprovalResponse(
  req: ApprovalRequest,
  response: RequestPermissionResponse,
): ApprovalResult {
  if (response.outcome.outcome === 'cancelled') {
    return { decision: 'cancelled' };
  }
  const optionId = response.outcome.optionId;
  if (req.display.kind === 'plan_review') {
    return mapPlanReviewOptionId(req.display, optionId);
  }
  switch (optionId) {
    case APPROVE_ONCE_OPTION_ID:
    case 'approve':
      return { decision: 'approved' };
    case APPROVE_ALWAYS_OPTION_ID:
    case 'approve_for_session':
      return { decision: 'approved', scope: 'session' };
    case REJECT_OPTION_ID:
      return { decision: 'rejected' };
    default:
      return { decision: 'error', error: 'invalid_option' };
  }
}

function mapPlanReviewOptionId(
  display: Extract<ApprovalRequest['display'], { kind: 'plan_review' }>,
  optionId: string,
): ApprovalResult {
  if (optionId === PLAN_APPROVE_OPTION_ID) {
    return { decision: 'approved' };
  }
  if (optionId === PLAN_REVISE_OPTION_ID) {
    return { decision: 'rejected', selectedLabel: 'Revise' };
  }
  if (optionId === PLAN_REJECT_AND_EXIT_OPTION_ID) {
    return { decision: 'rejected', selectedLabel: 'Reject and Exit' };
  }
  const match = /^plan_opt_(\d+)$/.exec(optionId);
  if (match) {
    const i = Number(match[1]);
    const opts = display.options;
    if (opts !== undefined && Number.isInteger(i) && i >= 0 && i < opts.length) {
      return { decision: 'approved', selectedLabel: opts[i]!.label };
    }
  }
  return { decision: 'error', error: 'invalid_option' };
}

function inputThatWillRun(display: ApprovalRequest['display'], requested: unknown): unknown {
  if (display.kind === 'generic') return display.detail ?? requested;
  if (display.kind !== 'command') return requested;
  const { command, cwd } = display;
  return { ...(typeof requested === 'object' ? requested : undefined), command, ...(cwd === undefined ? undefined : { cwd }) };
}

export function buildPermissionToolCallUpdate(req: ApprovalRequest, subagentName?: string, args?: unknown): ToolCallUpdate {
  const rawId = req.toolCallId ?? req.toolName;
  const turnCallId = req.turnId !== undefined ? acpToolCallId(req.turnId, rawId) : rawId;
  const toolCallId = subagentName === undefined || req.agentId === undefined ? turnCallId : `${req.agentId}:${turnCallId}`;
  const { display } = req;
  const content: ToolCallContent[] = [];
  const headlineEntry = displayBlockToAcpContent(display);
  if (headlineEntry !== null) {
    content.push(headlineEntry);
  }
  if (display.kind === 'command') {
    content.push({ type: 'content', content: { type: 'text', text: display.command } });
    if (display.cwd !== undefined) {
      content.push({ type: 'content', content: { type: 'text', text: `Working directory\n${display.cwd}` } });
    }
  }
  if (display.kind === 'file_io' && display.operation === 'write' && headlineEntry === null && display.content !== undefined) {
    content.push({ type: 'content', content: { type: 'text', text: display.content } });
  }
  if (display.kind === 'generic' && display.detail !== undefined) {
    content.push({ type: 'content', content: { type: 'text', text: stringifyArgs(display.detail, 2) } });
  }
  if (subagentName !== undefined) {
    content.push({ type: 'content', content: { type: 'text', text: `sub agent · ${subagentName}` } });
  }
  const review = req.approvalDetail;
  const prompt = review === undefined
    ? `Requesting approval to ${req.action}`
    : `${[formatApprovalReviewTitle(review), review.reason].filter(Boolean).join(': ')}\n\nRequesting approval to ${req.action}`;
  content.push({
    type: 'content',
    content: { type: 'text', text: prompt },
  });
  const locations = toolCallLocations(req.toolName, undefined, display);
  const rawInput = inputThatWillRun(display, args);
  return {
    toolCallId,
    title: req.toolName,
    kind: inferToolKind(req.toolName),
    content,
    ...(rawInput === undefined ? {} : { rawInput }),
    ...(locations === undefined ? {} : { locations }),
  };
}

export function attachSelectedLabel(
  response: RequestPermissionResponse,
  approval: ApprovalResponse,
  options: readonly PermissionOption[],
): ApprovalResponse {
  const outcome = response.outcome;
  if (outcome.outcome !== 'selected') return approval;
  if (
    outcome.optionId.startsWith('plan_opt_') ||
    outcome.optionId === PLAN_APPROVE_OPTION_ID ||
    outcome.optionId === PLAN_REVISE_OPTION_ID ||
    outcome.optionId === PLAN_REJECT_AND_EXIT_OPTION_ID
  ) {
    return approval;
  }
  const matched = options.find((o) => o.optionId === outcome.optionId);
  if (!matched) return approval;
  return { ...approval, selectedLabel: matched.name };
}
