import type { UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted, LoopTurn, TurnTrigger } from '@moonshot-ai/core/loop/index';

export function stubTurnFacts(
  event: LoopEmitted,
  message?: UserMessage,
  triggerOverride?: TurnTrigger,
): LoopTurn | undefined {
  if (!('turnId' in event)) return undefined;
  if (event.type === 'turn.started' || event.type === 'turn.resumed') {
    const trigger = triggerOverride ?? event.trigger;
    const startBlocked = event.type === 'turn.started' && event.startBlocked === true;
    const promptOnly = event.type === 'turn.started' && event.promptOnly === true;
    const promptIds = event.type === 'turn.resumed'
      ? (message?.attributes?.promptId === undefined ? [] : [message.attributes.promptId])
      : [...event.promptIds];
    return {
      id: event.turnId,
      kind: event.type === 'turn.resumed' ? 'resume' : trigger === 'continue' ? 'continue' : 'prompt',
      trigger,
      step: event.type === 'turn.resumed' ? event.step : 0,
      bypassMaxSteps: false,
      promptOnly,
      pending: [],
      announced: true,
      startBlocked,
      gatePassed: !startBlocked && (event.type === 'turn.resumed' || promptOnly),
      promptIds,
      headPromptId: message?.attributes?.promptId ?? promptIds[0],
      ...(trigger === 'continue' || message?.attributes?.origin === undefined ? {} : { origin: message.attributes.origin }),
      ...(trigger === 'continue' || message === undefined ? {} : { message }),
    };
  }
  return undefined;
}
