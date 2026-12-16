import { boundedResult, type ToolResultLimiter } from '@moonshot-ai/core/tool/result-limit';
import { generateTaskId } from '@moonshot-ai/core/task/control';
import type { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';

export const defaultToolResultLimiter: ToolResultLimiter = boundedResult({
  nextStep: 'Use Read with output_path to page through the saved output, or Grep to search it.',
});

export function preserveInTaskOutputs(
  taskOutputs: IAgentTaskOutputService,
  toolName: string,
): (text: string) => Promise<string | undefined> {
  return async (text) => {
    try {
      return await taskOutputs.writeTaskOutput(generateTaskId(`${toolName}-result`), text);
    } catch {
      return undefined;
    }
  };
}
