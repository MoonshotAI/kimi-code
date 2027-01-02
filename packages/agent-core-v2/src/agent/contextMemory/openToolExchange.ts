import { createToolMessage, type AssistantMessage, type Message } from '@moonshot-ai/core/llm/message';

export const INHERITED_IN_FLIGHT_TOOL_OUTPUT =
  'This tool call was still executing when this conversation snapshot was inherited from the source agent, so its result is not part of this context. The outcome is unknown — do not assume it succeeded or failed, and do not wait for it.';

export function closeTrailingOpenToolExchange(
  history: readonly Message[],
): Message[] {
  let lastNonToolIndex = history.length - 1;
  while (lastNonToolIndex >= 0 && history[lastNonToolIndex]?.role === 'tool') {
    lastNonToolIndex -= 1;
  }

  const assistant = history[lastNonToolIndex];
  if (assistant === undefined) return [];
  if (assistant.role !== 'assistant' || assistant.toolCalls.length === 0) return [...history];

  const answeredToolCallIds = new Set(
    history
      .slice(lastNonToolIndex + 1)
      .filter((message) => message.role === 'tool')
      .map((message) => message.toolCallId),
  );
  const openCalls = assistant.toolCalls.filter(
    (toolCall) => !answeredToolCallIds.has(toolCall.id),
  );
  if (openCalls.length === 0) return [...history];
  return [
    ...history.slice(0, lastNonToolIndex),
    settlePartialAssistant(assistant),
    ...history.slice(lastNonToolIndex + 1),
    ...openCalls.map((toolCall) =>
      createToolMessage(toolCall.id, INHERITED_IN_FLIGHT_TOOL_OUTPUT),
    ),
  ];
}

function settlePartialAssistant(assistant: AssistantMessage): AssistantMessage {
  if (assistant.attributes?.partial !== true) return assistant;
  const { partial: _partial, ...rest } = assistant.attributes;
  return Object.keys(rest).length === 0
    ? { role: 'assistant', content: assistant.content, toolCalls: assistant.toolCalls }
    : { ...assistant, attributes: rest };
}
