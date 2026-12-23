import type { AppQueuedInput } from '@moonshot-ai/app-core/api';

export function movedQueue(
  entries: readonly AppQueuedInput[],
  promptId: string,
  beforePromptId: string | undefined,
): readonly AppQueuedInput[] | undefined {
  const moved = entries.find((entry) => entry.promptId === promptId);
  if (moved === undefined || promptId === beforePromptId) return undefined;
  const rest = entries.filter((entry) => entry.promptId !== promptId);
  const index = beforePromptId === undefined ? rest.length : rest.findIndex((entry) => entry.promptId === beforePromptId);
  if (index < 0) return undefined;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
}
