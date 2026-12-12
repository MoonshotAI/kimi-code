import type { IWaitUntil } from '#/_base/event';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';

import type {
  ExecutableToolResult,
  RegisteredTool,
  ToolAccesses,
} from '#/tool/toolContract';
import type { AgentToolExecutionMetadata } from './toolPrepared';

export interface ToolExecutionHookContext {
  readonly turnId: number;
  readonly signal: AbortSignal;
  readonly trace?: LLMRequestTrace;
  readonly toolCall: ToolCall;
  readonly toolCalls: readonly ToolCall[];
  readonly tool?: RegisteredTool | undefined;
  readonly args: unknown;
}

export interface ResolvedToolExecutionHookContext extends ToolExecutionHookContext {
  readonly execution: AgentToolExecutionMetadata;
}

export interface WillExecuteToolEvent extends IWaitUntil {
  readonly turnId: number;
  readonly toolCall: ToolCall;
  readonly execution: AgentToolExecutionMetadata;
  readonly args: unknown;
}

export type ToolExecutionOutcome =
  | 'executed'
  | 'preflight-rejected'
  | 'resolution-failed'
  | 'vetoed'
  | 'aborted'
  | 'synthetic'
  | 'skipped';

export interface ToolDidExecuteContext extends ToolExecutionHookContext {
  readonly outcome: ToolExecutionOutcome;
  readonly accesses?: ToolAccesses;
  result: ExecutableToolResult;
}
