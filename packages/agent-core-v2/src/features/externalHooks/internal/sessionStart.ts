import { createUserMessage, type Message } from '@moonshot-ai/core/llm/message';

import type { PromptOrigin } from '#/agent/contextMemory/types';

import { renderHookResult } from './userPrompt';

export const SESSION_START_HOOK_VARIANT = 'session_start_hook';

export function sessionStartHookEntry(additionalContext: string): Message {
  return createUserMessage(renderHookResult('SessionStart', additionalContext), {
    origin: { kind: 'injection', variant: SESSION_START_HOOK_VARIANT } as PromptOrigin,
  });
}
