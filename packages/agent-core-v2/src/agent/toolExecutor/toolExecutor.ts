import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { SystemMessage, UserMessage } from '@moonshot-ai/core/llm/message';
import type { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type {
  AfterExecuteHookContext,
  ExecutableTool as CoreExecutableTool,
  ToolArgsRewriteHook,
  ToolCallRejection,
  ToolDecisionContext,
  ToolExecutionHandler,
  ToolExecutorHook,
  ToolPermitHook,
  ToolPrepareContext,
  ToolResultSettleHook,
} from '@moonshot-ai/core/tool/types';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type { AgentTaskFields } from '#/features/task/agent/handler';
import type { AnyNativeExecutableTool, ToolExecutionOrigin } from '#/tool/toolContract';

import type { AgentToolPrepared, AgentToolPreparation, AgentToolResultFields } from './toolPrepared';

export type { AgentToolPrepared, AgentToolPreparation, AgentToolResultFields } from './toolPrepared';

export interface AgentToolContext {
  readonly origin: ToolExecutionOrigin;
  readonly turnId: number;
  readonly step?: number | undefined;
  readonly trace?: LLMRequestTrace | undefined;
  readonly metadata?: unknown;
  readonly steerSignal?: AbortSignal | undefined;
  readonly remind?: ((message: SystemMessage | UserMessage) => void) | undefined;
}

export interface AgentToolFields extends AgentToolResultFields {
  [key: string]: unknown;
  readonly status?: string;
  readonly statusReplace?: boolean;
  readonly progress?: {
    readonly text?: string;
    readonly percent?: number;
    readonly replace?: boolean;
  };
  readonly task?: AgentTaskFields;
}

export type AgentToolDecisionContext = ToolDecisionContext<unknown, AgentToolContext, AgentToolPreparation>;
export type AgentToolAfterContext = AfterExecuteHookContext<unknown, AgentToolContext, AgentToolPreparation>;

export type AgentCoreTool<Input = unknown, TPrepared = AgentToolPrepared> = CoreExecutableTool<
  Input,
  AgentToolContext,
  AgentToolFields,
  TPrepared
>;

export type NativeAgentTool<Input = unknown, TPrepared = AgentToolPrepared> = AgentCoreTool<Input, TPrepared> & {
  readonly _serviceBrand: undefined;
};

export interface AgentToolHook
  extends Omit<
    ToolExecutorHook<AgentToolContext, AgentToolPreparation>,
    'validating' | 'permitting' | 'confirming' | 'afterExecute'
  > {
  validating?(
    context: Readonly<ToolPrepareContext<unknown, AgentToolContext>>,
  ): ToolCallRejection | void | Promise<ToolCallRejection | void>;
}

export type AgentToolArgsRewriteHook = ToolArgsRewriteHook<AgentToolContext>;
export type AgentToolPermitHook = ToolPermitHook<AgentToolContext, AgentToolPreparation>;
export type AgentToolResultSettleHook = ToolResultSettleHook<AgentToolContext, AgentToolPreparation>;
export type AgentToolExecutionHandler = ToolExecutionHandler<AgentToolFields, AgentToolPreparation>;
export type AgentToolExecutor = ToolExecutor<AgentToolContext>;
export type ToolCallDupType = 'cross_step';

export interface IAgentToolExecutorService {
  readonly _serviceBrand: undefined;
  readonly executor: AgentToolExecutor;
  registerHook(hook: AgentToolHook): IDisposable;
  registerArgumentRewriter(hook: AgentToolArgsRewriteHook): IDisposable;
  registerPermitting(hook: AgentToolPermitHook): IDisposable;
  registerConfirming(hook: AgentToolPermitHook): IDisposable;
  registerResultSettler(hook: AgentToolResultSettleHook): IDisposable;
  registerRetiredTool(tool: AnyNativeExecutableTool): IDisposable;
  handlers(): readonly AgentToolExecutionHandler[];
  handler(taskId: string): AgentToolExecutionHandler | undefined;
  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined;
  release(taskId: string): void;
  recordDupType(toolCallId: string, dupType: ToolCallDupType): void;
}

export const IAgentToolExecutorService =
  createDecorator<IAgentToolExecutorService>('agentToolExecutorService');
