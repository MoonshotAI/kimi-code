import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { isToolDetachAck } from '@moonshot-ai/core/tool/tool-executor';
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import {
  hasSettledToolResult,
  settledToolIsError,
  settledToolNote,
  settledToolOpenFields,
  telemetryToolDurationMs,
  toolExecutionMetadata,
} from '#/agent/toolExecutor/toolPrepared';
import { splitSettledToolContent, type AgentToolResultData } from '#/agent/toolExecutor/toolResult';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

export interface ExecutedAgentToolResult {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly result: AgentToolResultData & {
    readonly description?: string;
    readonly display?: ToolInputDisplay;
    readonly approvalRule?: string;
  };
  readonly durationMs: number;
}

export interface ExecuteAgentToolOptions {
  readonly turnId: number;
  readonly signal?: AbortSignal;
  readonly trace?: LLMRequestTrace;
  readonly detach?: (toolCallId: string, text: string) => void;
}

export async function executeAgentTool(
  executor: IAgentToolExecutorService,
  calls: readonly ToolCall[],
  options: ExecuteAgentToolOptions,
): Promise<ExecutedAgentToolResult[]> {
  return Promise.all(calls.map(async (call) => {
    const handler = executor.executor.execute(call, {
      origin: 'loop',
      turnId: options.turnId,
      trace: options.trace,
    });
    const onAbort = (): void => {
      void handler.stop(options.signal?.reason);
    };
    if (options.signal?.aborted === true) onAbort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await handler;
      if (isToolDetachAck(response)) {
        const text = response.content.map((part) => part.type === 'text' ? part.text : '').join('\n');
        options.detach?.(call.id, text);
      }
      const final = await handler.wait();
      const snapshot = handler.snapshot();
      const prepared = snapshot.prepared;
      const hasResult = hasSettledToolResult(final);
      const { output, note } = splitSettledToolContent(final, hasResult ? settledToolNote(snapshot) : undefined);
      const { note: _openNote, brief: _openBrief, isError: _openIsError, ...openFields } = settledToolOpenFields(snapshot, final);
      const execution = prepared === undefined ? undefined : toolExecutionMetadata(prepared, call.name);
      const content = (value: typeof final.content) => value.every((part) => part.type === 'text')
        ? value.map((part) => part.type === 'text' ? part.text : '').join('')
        : value;
      const result: ExecutedAgentToolResult['result'] = {
        ...openFields,
        ...(note === undefined ? {} : { note }),
        output: final.outcome.type !== 'success' ? content(final.content) : output,
        isError: final.outcome.type === 'success' ? settledToolIsError(snapshot) : true,
        description: execution?.description,
        display: execution?.display,
        approvalRule: execution?.approvalRule,
      };
      return {
        toolCallId: call.id,
        toolName: call.name,
        result,
        durationMs: telemetryToolDurationMs(snapshot),
      };
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      executor.release(handler.taskId);
    }
  }));
}
