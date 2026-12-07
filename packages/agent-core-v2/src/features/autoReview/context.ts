import { createUserMessage, type ContentPart, type TextPart, type ToolCall } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart } from '#/_base/text/code-points';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { analyzeBashReadOnly } from '#/agent/permissionPolicy/policies/bash-read-only';
import { DEFAULT_APPROVE_TOOLS } from '#/agent/permissionPolicy/policies/default-tool-approve';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import type { IBashParserService } from '#/app/bashParser/bashParser';
import { renderPrompt } from '#/_base/utils/render-prompt';

import REVIEW_REQUEST from './auto-review-request.md?raw';

const SECTION_TAG = /<(\/?(?:environment|project_instructions|history|pending_action)\b)/gi;
const BASH_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;
export const REPLY_TO_MAX_CHARS = 2000;

export interface ReviewText {
  readonly role: 'human-instruction' | 'direct-parent-instruction' | 'constraint' | 'fact';
  readonly replyTo?: string;
  readonly content: readonly TextPart[];
}

export interface ReviewGitStatus {
  readonly cwd: string;
  readonly branch: string;
  readonly clean: boolean;
  readonly entries?: Readonly<Record<string, string>>;
}

export interface ReviewCallDecision {
  readonly decision: 'approved' | 'rejected' | 'review-denied';
  readonly scope?: 'session';
  readonly feedback?: string;
}

export type ReviewCallDecisions = Readonly<Record<string, ReviewCallDecision>>;

export function buildReviewMessages(
  messages: readonly ContextMessage[],
  inherited: readonly ReviewText[],
  instructions: string | undefined,
  instructionPaths: readonly string[] | undefined,
  cwd: string,
  context: ResolvedToolExecutionHookContext,
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
  gitStatus?: ReviewGitStatus,
): ReturnType<typeof createUserMessage>[] {
  const completedIds = new Set(
    messages.flatMap((message) => (message.role === 'tool' ? [message.toolCallId] : [])),
  );
  return [createUserMessage(renderPrompt(REVIEW_REQUEST, {
    environment: sectionJson({ cwd }),
    project_instructions: sectionJson({
      role: 'constraint',
      paths: instructionPaths ?? [],
      content: instructions ?? '',
    }),
    history: sectionJson([
      ...inherited.map((entry) => ({ kind: 'instruction', ...entry })),
      ...messages.flatMap((message, index) => [
        ...authorizationEntry(message, index, messages).map((entry) => ({ kind: 'instruction', ...entry })),
        ...actionEntries(message, completedIds, bashParser, callDecisions),
      ]),
    ]),
    pending_action: sectionJson({
      name: context.toolCall.name,
      arguments: context.args,
      gitStatus,
    }),
  }))];
}

function sectionJson(value: unknown): string {
  return JSON.stringify(value).replace(SECTION_TAG, '\\u003c$1');
}

export function extractAuthorization(messages: readonly ContextMessage[]): ReviewText[] {
  return messages.flatMap(authorizationEntry);
}

export function sameAuthorization(
  left: readonly ReviewText[],
  right: readonly ReviewText[],
): boolean {
  return left.length === right.length && left.every((entry, index) => {
    const other = right[index]!;
    return entry.role === other.role
      && entry.replyTo === other.replyTo
      && entry.content.length === other.content.length
      && entry.content.every((part, partIndex) => part.text === other.content[partIndex]!.text);
  });
}

function authorizationEntry(
  message: ContextMessage,
  index: number,
  messages: readonly ContextMessage[],
): ReviewText[] {
  if (message.role !== 'user') return [];
  const role = authorizationRole(message);
  if (role === undefined) return [];
  const content = message.content.flatMap(reviewPart);
  if (content.length === 0) return [];
  const replyTo = role === 'human-instruction' ? replyTarget(messages, index) : undefined;
  return [replyTo === undefined ? { role, content } : { role, replyTo, content }];
}

function replyTarget(messages: readonly ContextMessage[], index: number): string | undefined {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor]!;
    if (message.role === 'assistant') {
      const text = message.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n')
        .trim();
      if (text.length === 0) return undefined;
      return text.length > REPLY_TO_MAX_CHARS
        ? `…${text.slice(codePointBoundaryStart(text, text.length - REPLY_TO_MAX_CHARS))}`
        : text;
    }
    if (message.role === 'user' && authorizationRole(message) !== undefined) return undefined;
  }
  return undefined;
}

function authorizationRole(
  message: ContextMessage,
): 'human-instruction' | 'direct-parent-instruction' | 'constraint' | undefined {
  const { origin } = message;
  if (origin === undefined) return undefined;
  if (origin.kind === 'user' || origin.kind === 'plugin_command') return 'human-instruction';
  if (origin.kind === 'skill_activation' && origin.trigger === 'user-slash') return 'human-instruction';
  if (origin.kind === 'system_trigger' && origin.name === 'subagent') return 'direct-parent-instruction';
  if (origin.kind === 'compaction_summary') return 'constraint';
  return undefined;
}

function actionEntries(
  message: ContextMessage,
  completedIds: ReadonlySet<string>,
  bashParser: IBashParserService,
  callDecisions: ReviewCallDecisions | undefined,
): unknown[] {
  if (message.role !== 'assistant') return [];
  return message.toolCalls
    .filter(
      (call) =>
        completedIds.has(call.id) &&
        (callDecisions?.[call.id] !== undefined || !needsNoApproval(call, bashParser)),
    )
    .map((call) => {
      const entry = callDecisions?.[call.id];
      return {
        kind: 'tool-call',
        role: 'fact',
        id: call.id,
        name: call.name,
        arguments: call.arguments ?? '',
        ...(entry === undefined
          ? {}
          : {
              outcome: entry.decision,
              ...(entry.scope === undefined ? {} : { scope: entry.scope }),
              ...(entry.feedback === undefined ? {} : { feedback: entry.feedback }),
            }),
      };
    });
}

function needsNoApproval(call: ToolCall, bashParser: IBashParserService): boolean {
  if (DEFAULT_APPROVE_TOOLS.has(call.name)) return true;
  if (call.name !== 'Bash' || call.arguments === null) return false;
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    return false;
  }
  if (typeof args !== 'object' || args === null) return false;
  const command = (args as { readonly command?: unknown }).command;
  if (typeof command !== 'string') return false;
  return analyzeBashReadOnly(bashParser.parse(command, BASH_PARSE_OPTIONS)).rejection === undefined;
}

function reviewPart(part: ContentPart): TextPart[] {
  if (isUserPromptSubmitHookPart(part)) return [];
  if (part.type === 'text') return [part];
  return [{ type: 'text', text: `[${part.type} attachment omitted]` }];
}
