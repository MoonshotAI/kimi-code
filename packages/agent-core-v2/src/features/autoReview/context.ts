import { createUserMessage, type ContentPart, type TextPart, type ToolCall, type ToolMessage } from '@moonshot-ai/core/llm/message';
import { codePointBoundaryStart, sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { analyzeBashReadOnly } from '#/agent/permissionPolicy/policies/bash-read-only';
import { DEFAULT_APPROVE_TOOLS } from '#/agent/permissionPolicy/policies/default-tool-approve';
import type { PermissionPolicyContext } from '#/agent/permissionPolicy/types';
import type { IBashParserService } from '#/app/bashParser/bashParser';
import { renderPrompt } from '#/_base/utils/render-prompt';

import REVIEW_REQUEST from './auto-review-request.md?raw';

const SECTION_TAG = /<(\/?(?:project_instructions|history|pending_action)\b)/gi;
const BASH_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;
const DETACHED_QUESTION_RESULT = /^task_id: (\S+)\nstatus: running/;
const QUESTION_ANSWER_BLOCK = /<answer>\n([\s\S]*?)\n<\/answer>/;
export const REPLY_TO_MAX_CHARS = 2000;
export const EDIT_OLD_STRING_MAX_CHARS = 3000;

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
  readonly decision: 'approved' | 'rejected' | 'review-denied' | 'review-escalated';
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
  context: PermissionPolicyContext,
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
  gitStatus?: ReviewGitStatus,
): ReturnType<typeof createUserMessage>[] {
  return renderReviewRequest(
    [
      ...inherited.map((entry) => ({ kind: 'instruction', ...entry })),
      ...historyEntries(messages, bashParser, callDecisions).flat(),
    ],
    instructions,
    instructionPaths,
    cwd,
    context,
    gitStatus,
  );
}

/** What the reviewer sees of each message, in the order of `messages`. */
export function historyEntries(
  messages: readonly ContextMessage[],
  bashParser: IBashParserService,
  callDecisions?: ReviewCallDecisions,
): unknown[][] {
  const toolResults = toolResultsOf(messages);
  const backgroundQuestions = backgroundQuestionCalls(messages, toolResults);
  return messages.map((message, index) => {
    const answered = backgroundQuestionEntry(message, backgroundQuestions);
    return [
      ...authorizationEntry(message, index, messages).map((entry) => ({ kind: 'instruction', ...entry })),
      ...(answered === undefined ? [] : [answered]),
      ...actionEntries(message, toolResults, bashParser, callDecisions),
    ];
  });
}

/** Only the questions the user answered, for each message. */
export function questionEntries(messages: readonly ContextMessage[]): unknown[][] {
  const toolResults = toolResultsOf(messages);
  const backgroundQuestions = backgroundQuestionCalls(messages, toolResults);
  return messages.map((message) => {
    if (message.role !== 'assistant') {
      const answered = backgroundQuestionEntry(message, backgroundQuestions);
      return answered === undefined ? [] : [answered];
    }
    return message.toolCalls.flatMap((call) => {
      const result = call.name === 'AskUserQuestion' ? toolResults.get(call.id) : undefined;
      const entry = result === undefined ? undefined : answeredQuestionEntry(call, result);
      return entry === undefined ? [] : [entry];
    });
  });
}

export function toolResultsOf(messages: readonly ContextMessage[]): ReadonlyMap<string, ToolMessage> {
  return new Map(
    messages.flatMap((message) => (message.role === 'tool' ? [[message.toolCallId, message] as const] : [])),
  );
}

export function renderReviewRequest(
  history: readonly unknown[],
  instructions: string | undefined,
  instructionPaths: readonly string[] | undefined,
  cwd: string,
  context: PermissionPolicyContext,
  gitStatus?: ReviewGitStatus,
): ReturnType<typeof createUserMessage>[] {
  return [createUserMessage(renderPrompt(REVIEW_REQUEST, {
    project_instructions: sectionJson({
      role: 'constraint',
      paths: instructionPaths ?? [],
      content: instructions ?? '',
    }),
    history: sectionJson(history),
    pending_action: sectionJson({
      cwd,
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
      return endOfReply(text);
    }
    if (message.role === 'user' && authorizationRole(message) !== undefined) return undefined;
  }
  return undefined;
}

export function endOfReply(text: string): string {
  return text.length > REPLY_TO_MAX_CHARS
    ? `…${text.slice(codePointBoundaryStart(text, text.length - REPLY_TO_MAX_CHARS))}`
    : text;
}

export function authorizationRole(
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
  toolResults: ReadonlyMap<string, ToolMessage>,
  bashParser: IBashParserService,
  callDecisions: ReviewCallDecisions | undefined,
): unknown[] {
  if (message.role !== 'assistant') return [];
  return message.toolCalls.flatMap((call) => {
    const result = toolResults.get(call.id);
    if (result === undefined) return [];
    if (call.name === 'AskUserQuestion') {
      const entry = answeredQuestionEntry(call, result);
      return entry === undefined ? [] : [entry];
    }
    if (callDecisions?.[call.id] === undefined && needsNoApproval(call, bashParser)) return [];
    const entry = callDecisions?.[call.id];
    return [{
      kind: 'tool-call',
      role: 'fact',
      id: call.id,
      name: call.name,
      arguments: historyCallArguments(call),
      ...(entry === undefined
        ? {}
        : {
            outcome: entry.decision,
            ...(entry.scope === undefined ? {} : { scope: entry.scope }),
            ...(entry.feedback === undefined ? {} : { feedback: entry.feedback }),
          }),
    }];
  });
}

function historyCallArguments(call: ToolCall): string {
  if (call.arguments === null) return '';
  if (call.name !== 'Edit') return call.arguments;
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    return call.arguments;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return call.arguments;
  }
  const record = parsed as Record<string, unknown>;
  const oldString = record['old_string'];
  if (typeof oldString !== 'string' || oldString.length <= EDIT_OLD_STRING_MAX_CHARS) {
    return call.arguments;
  }
  return JSON.stringify({
    ...record,
    old_string: `${sliceOnCodePointBoundary(oldString, EDIT_OLD_STRING_MAX_CHARS)}…`,
    old_string_truncated: true,
  });
}

export function messageText(message: ContextMessage): string {
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function backgroundQuestionCalls(
  messages: readonly ContextMessage[],
  toolResults: ReadonlyMap<string, ToolMessage>,
): ReadonlyMap<string, ToolCall> {
  const calls = new Map<string, ToolCall>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls) {
      if (call.name !== 'AskUserQuestion') continue;
      const result = toolResults.get(call.id);
      if (result === undefined || result.attributes?.isError === true) continue;
      const taskId = DETACHED_QUESTION_RESULT.exec(messageText(result))?.[1];
      if (taskId !== undefined) calls.set(taskId, call);
    }
  }
  return calls;
}

function backgroundQuestionEntry(
  message: ContextMessage,
  backgroundQuestions: ReadonlyMap<string, ToolCall>,
): unknown {
  if (message.role !== 'user') return undefined;
  const { origin } = message;
  if (origin?.kind !== 'task' || origin.status !== 'completed') return undefined;
  const call = backgroundQuestions.get(origin.taskId);
  if (call === undefined) return undefined;
  const block = QUESTION_ANSWER_BLOCK.exec(messageText(message))?.[1];
  if (block === undefined) return undefined;
  const answers = parseAnswerMap(block.replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
  return questionEntryFromAnswers(call, answers);
}

function answeredQuestionEntry(call: ToolCall, result: ToolMessage): unknown {
  if (result.attributes?.isError === true) return undefined;
  return questionEntryFromAnswers(call, parseAnswerMap(messageText(result)));
}

function parseAnswerMap(text: string): Readonly<Record<string, unknown>> | undefined {
  let output: unknown;
  try {
    output = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof output !== 'object' || output === null) return undefined;
  const answers = (output as { readonly answers?: unknown }).answers;
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) return undefined;
  return answers as Readonly<Record<string, unknown>>;
}

export function shownQuestion(question: string): string {
  return sliceOnCodePointBoundary(question, 1000);
}

function questionEntryFromAnswers(
  call: ToolCall,
  answerMap: Readonly<Record<string, unknown>> | undefined,
): unknown {
  if (answerMap === undefined || call.arguments === null) return undefined;
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    return undefined;
  }
  const questions = typeof args === 'object' && args !== null
    ? (args as { readonly questions?: unknown }).questions
    : undefined;
  if (!Array.isArray(questions)) return undefined;
  const answered = questions.flatMap((question) => {
    if (typeof question !== 'object' || question === null) return [];
    const item = question as {
      readonly question?: unknown;
      readonly options?: unknown;
    };
    if (typeof item.question !== 'string' || !Object.hasOwn(answerMap, item.question)) return [];
    const answer = answerMap[item.question];
    if (typeof answer !== 'string' && answer !== true) return [];
    const options = Array.isArray(item.options)
      ? item.options.flatMap((option) => {
          if (typeof option !== 'object' || option === null) return [];
          const { label, description } = option as { readonly label?: unknown; readonly description?: unknown };
          if (typeof label !== 'string') return [];
          return [{
            label: sliceOnCodePointBoundary(label, 200),
            ...(typeof description === 'string' && description.length > 0
              ? { description: sliceOnCodePointBoundary(description, 500) }
              : {}),
          }];
        })
      : [];
    return [{
      question: shownQuestion(item.question),
      options,
      answer: typeof answer === 'string' ? sliceOnCodePointBoundary(answer, 1000) : answer,
    }];
  });
  return answered.length === 0
    ? undefined
    : { kind: 'question', role: 'human-instruction', questions: answered };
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

export function reviewPart(part: ContentPart): TextPart[] {
  if (isUserPromptSubmitHookPart(part)) return [];
  if (part.type === 'text') return [part];
  return [{ type: 'text', text: `[${part.type} attachment omitted]` }];
}
