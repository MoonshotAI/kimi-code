import { userPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { TextPart } from '@moonshot-ai/core/llm/message';

import type { HookResult } from './types';

export function renderHookResult(event: string, message: string): string {
  return `<hook_result hook_event="${event}">\n${message}\n</hook_result>`;
}

export interface RenderedHookResult {
  readonly event: string;
  readonly message: string;
  readonly text: string;
}

export interface RenderedUserPromptHookParts {
  readonly event: string;
  readonly messages: readonly string[];
  readonly parts: readonly TextPart[];
}

export function renderUserPromptHookResult(
  results: readonly HookResult[] | undefined,
): RenderedUserPromptHookParts | undefined {
  const messages: string[] = [];
  const parts: TextPart[] = [];
  for (const result of results ?? []) {
    if (result.action === 'block' || result.timedOut === true) continue;
    if (result.exitCode !== undefined && result.exitCode !== 0) continue;
    const context = result.additionalContext?.trim();
    if (context !== undefined && context.length > 0) {
      parts.push(userPromptSubmitHookPart(renderHookResult('UserPromptSubmit', context)));
    }
    const message = userPromptHookMessage(result);
    if (message === undefined) continue;
    messages.push(message);
    parts.push(userPromptSubmitHookPart(renderHookResult('UserPromptSubmit', message)));
  }
  if (parts.length === 0) return undefined;
  return { event: 'UserPromptSubmit', messages, parts };
}

export function renderUserPromptHookBlockResult(
  results: readonly HookResult[] | undefined,
): RenderedHookResult | undefined {
  const block = results?.find((result) => result.action === 'block');
  if (block === undefined) return undefined;
  const message = block.message?.trim();
  if (message !== undefined && message.length > 0) {
    return {
      event: 'UserPromptSubmit',
      message,
      text: renderHookResult('UserPromptSubmit', message),
    };
  }
  const reason = block.reason?.trim();
  const result =
    reason === undefined || reason.length === 0 ? 'Blocked by UserPromptSubmit hook' : reason;
  return {
    event: 'UserPromptSubmit',
    message: result,
    text: renderHookResult('UserPromptSubmit', result),
  };
}

function userPromptHookMessage(result: HookResult): string | undefined {
  const message = result.message?.trim();
  if (message !== undefined && message.length > 0) return message;
  if (result.structuredOutput === true) return undefined;
  const stdout = result.stdout?.trim();
  return stdout === undefined || stdout.length === 0 ? undefined : stdout;
}
