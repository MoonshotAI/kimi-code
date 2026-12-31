import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import type { IAgentLoopService } from '#/agent/loop/loop';

type PromptInboxLoop = Pick<IAgentLoopService, 'snapshot' | 'loop'>;

export function queuedPromptQueueLength(
  loop: PromptInboxLoop | undefined,
  event: Extract<LoopEmitted, { type: 'prompt.submitted' | 'prompt.notified' }>,
): number | undefined {
  if (loop === undefined) return undefined;
  const promptId = event.message.attributes?.promptId;
  const inbox = loop.loop?.state.inbox;
  if (promptId === undefined || inbox === undefined) return undefined;
  if (event.type === 'prompt.submitted') {
    return inbox.normal.some((entry) => entry.attributes?.promptId === promptId)
      ? Math.max(1, loop.snapshot().queue.length)
      : undefined;
  }
  if (event.message.attributes?.promptOnly === true) return undefined;
  return inbox.notify.some((entry) => entry.attributes?.promptId === promptId)
    ? loop.snapshot().queue.length + 1
    : undefined;
}
