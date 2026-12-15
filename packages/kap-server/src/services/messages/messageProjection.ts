import { projectPromptContentParts } from '@moonshot-ai/agent-core-v2';
import { isUserPromptSubmitHookPart } from '@moonshot-ai/agent-core-v2/agent/contextMemory/hookParts';
import { stripBundledSkillBlocks, type SteerMessage } from '@moonshot-ai/core/llm/origin';

import type { MessageContent } from '../../protocol/message';

export { projectPromptContentParts } from '@moonshot-ai/agent-core-v2';

export function projectUserContent(
  message: SteerMessage,
  options?: { readonly includeAudio?: boolean },
): MessageContent[] {
  const origin = message.origin as { readonly kind: string; readonly name?: unknown } | undefined;
  if (origin?.kind === 'retry' || (origin?.kind === 'system_trigger' && origin.name !== 'subagent')) return [];
  return projectPromptContentParts(
    stripBundledSkillBlocks(message).filter((part) => !isUserPromptSubmitHookPart(part)),
    options,
  );
}
