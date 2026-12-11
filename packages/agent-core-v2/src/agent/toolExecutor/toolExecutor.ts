import { createDecorator } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { AgentTaskFields } from '#/agent/task/handler';
import type {
  LegacyToolAgentContext,
  LegacyToolFields,
  LegacyToolPreparation,
  ToolArgsRewriteHook,
  ToolCallRejection,
  ToolExecutionHandler,
  ToolExecutor,
  ToolExecutorHook,
  ToolPermitHook,
  ToolPrepareContext,
  ToolResultSettleHook,
} from '#/tool/executor';

export interface AgentToolFields extends LegacyToolFields {
  readonly task?: AgentTaskFields;
}

export interface AgentToolHook
  extends Omit<
    ToolExecutorHook<LegacyToolAgentContext, LegacyToolPreparation>,
    'validating' | 'permitting' | 'afterExecute'
  > {
  validating?(
    context: Readonly<ToolPrepareContext<unknown, LegacyToolAgentContext>>,
  ): ToolCallRejection | void | Promise<ToolCallRejection | void>;
}

export type AgentToolArgsRewriteHook = ToolArgsRewriteHook<LegacyToolAgentContext>;
export type AgentToolPermitHook = ToolPermitHook<LegacyToolAgentContext, LegacyToolPreparation>;
export type AgentToolResultSettleHook = ToolResultSettleHook<LegacyToolAgentContext, LegacyToolPreparation>;
export type AgentToolExecutionHandler = ToolExecutionHandler<AgentToolFields, LegacyToolPreparation>;
export type AgentToolExecutor = ToolExecutor<LegacyToolAgentContext>;
export type ToolCallDupType = 'cross_step';

export interface IAgentToolExecutorService {
  readonly _serviceBrand: undefined;
  readonly executor: AgentToolExecutor;
  registerHook(hook: AgentToolHook): IDisposable;
  registerArgumentRewriter(hook: AgentToolArgsRewriteHook): IDisposable;
  registerPermitting(hook: AgentToolPermitHook): IDisposable;
  registerResultSettler(hook: AgentToolResultSettleHook): IDisposable;
  handlers(): readonly AgentToolExecutionHandler[];
  handler(taskId: string): AgentToolExecutionHandler | undefined;
  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined;
  release(taskId: string): void;
  recordDupType(toolCallId: string, dupType: ToolCallDupType): void;
}

export const IAgentToolExecutorService =
  createDecorator<IAgentToolExecutorService>('agentToolExecutorService');
