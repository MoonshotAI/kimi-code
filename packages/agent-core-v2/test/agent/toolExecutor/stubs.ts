import { type IWaitUntilData } from '#/_base/event';
import { toDisposable } from '#/_base/di/lifecycle';
import { BugIndicatingError } from '@moonshot-ai/core/hook';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type { ToolResult, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { LLMRequestTrace } from '#/agent/loop/requestObservation';
import type {
  PermissionPolicyContext,
  ToolAuthorizationDecision,
} from '#/agent/permissionPolicy/types';
import type {
  IAgentToolExecutorService,
  AgentToolArgsRewriteHook,
  AgentToolDecisionContext,
  AgentToolHook,
  AgentToolPermitHook,
  AgentToolResultSettleHook,
} from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';
import {
  toolResultDataToReturn,
  type AgentToolResultData,
  type ToolDidExecuteContext,
} from '#/agent/toolExecutor/toolResult';
import { toolExecutorHook } from '../../harness/toolHooks';

export interface TestToolHookContext {
  readonly turnId: number;
  readonly signal: AbortSignal;
  readonly trace?: LLMRequestTrace | undefined;
  readonly toolCall: ToolCall;
  readonly toolCalls: readonly ToolCall[];
  readonly args: unknown;
  readonly execution: AgentToolExecutionMetadata;
}

export type TestWillExecuteToolEvent = IWaitUntilData<{
  readonly turnId: number;
  readonly toolCall: ToolCall;
  readonly execution: AgentToolExecutionMetadata;
  readonly args: unknown;
}>;

export function vetoOf(
  decision: ToolAuthorizationDecision | undefined,
): AgentToolResultData | undefined {
  return decision?.kind === 'deny' ? decision.result : undefined;
}

export interface ToolExecutorEventStubs {
  readonly executor: IAgentToolExecutorService;
  fireBeforeExecute(
    context: TestToolHookContext | PermissionPolicyContext,
  ): Promise<ToolAuthorizationDecision | undefined>;
  fireDidExecute(context: ToolDidExecuteContext): void;
  fireWillExecute(
    data: TestWillExecuteToolEvent,
    signal: AbortSignal,
  ): Promise<void>;
}

export function stubToolExecutorEvents(): ToolExecutorEventStubs {
  const hooks: AgentToolHook[] = [];
  const implementers = new Map<string, unknown>();
  const registerImplementer = <T>(point: string, hook: T): { dispose: () => void } => {
    if (implementers.has(point)) {
      throw new BugIndicatingError(`hook point "${point}" already has an active implementer`);
    }
    implementers.set(point, hook);
    return toDisposable(() => {
      if (implementers.get(point) === hook) implementers.delete(point);
    });
  };
  const executor: IAgentToolExecutorService = {
    _serviceBrand: undefined,
    executor: new ToolExecutor([]),
    registerHook(hook) {
      hooks.push(hook);
      return toDisposable(() => {
        const index = hooks.indexOf(hook);
        if (index >= 0) hooks.splice(index, 1);
      });
    },
    registerArgumentRewriter: (hook: AgentToolArgsRewriteHook) => registerImplementer('validating', hook),
    registerPermitting: (hook: AgentToolPermitHook) => registerImplementer('permitting', hook),
    registerConfirming: () => toDisposable(() => {}),
    registerResultSettler: (hook: AgentToolResultSettleHook) => registerImplementer('afterExecute', hook),
    registerRetiredTool: () => toDisposable(() => {}),
    handlers: () => [],
    handler: () => undefined,
    handlerForCall: () => undefined,
    release: () => {},
    recordDupType: () => {},
  };
  return {
    executor,
    fireBeforeExecute: async (context) => {
      const decisionContext = decisionContextOf(context);
      const starting = await toolExecutorHook(hooks).starting?.(decisionContext);
      if (starting?.result !== undefined) {
        return { kind: 'deny', result: resultDataOfReturn(starting.result) };
      }
      const permitted = await (implementers.get('permitting') as AgentToolPermitHook | undefined)?.(decisionContext);
      if (permitted?.result !== undefined) {
        return { kind: 'deny', result: resultDataOfReturn(permitted.result) };
      }
      return decisionContext.context.metadata === undefined
        ? undefined
        : { kind: 'approve', executionMetadata: decisionContext.context.metadata };
    },
    fireDidExecute: (context) => {
      const converted = toolResultDataToReturn(context.result, context.toolCall.name);
      const outcome: ToolResult['outcome'] = context.outcome === 'aborted'
        ? {
            type: 'aborted',
            error: { outcome: 'aborted', type: 'stopped', phase: 'execute', reason: 'aborted' },
          }
        : context.result.isError === true
          ? {
              type: 'failed',
              error: {
                outcome: 'failed',
                type: context.outcome === 'preflight-rejected' ? 'invalid' : 'error',
                phase: context.outcome === 'preflight-rejected' ? 'validate' : 'execute',
                reason: converted.outcome === 'failed' ? converted.reason : 'failed',
              },
            }
          : { type: 'success' };
      const result: ToolResult = {
        toolCallId: context.toolCall.id,
        content: converted.content,
        outcome,
      };
      const snapshot = {
        id: context.toolCall.id,
        taskId: 'stub-task',
        name: context.toolCall.name,
        status: outcome.type === 'success' ? 'success' as const : outcome.type === 'aborted' ? 'aborted' as const : 'failed' as const,
        phase: 'after-execute' as const,
        args: context.args,
        timing: {
          total: { startedAt: 0, endedAt: 0, elapsedMs: 0 },
          execute: { startedAt: 0, endedAt: 0, elapsedMs: 0 },
        },
        detached: false,
        fields: {
          ...(context.result.note === undefined ? {} : { note: context.result.note }),
          ...(context.result.isError === undefined ? {} : { isError: context.result.isError }),
        },
        prepared: {
          approvalRule: context.toolCall.name,
          accesses: context.accesses,
        },
        result,
      };
      toolExecutorHook(hooks).observe?.({
        call: context.toolCall,
        context: { origin: 'loop', turnId: context.turnId, trace: context.trace },
        handler: { taskId: 'stub-task', snapshot: () => snapshot } as never,
        type: 'change',
        previous: snapshot,
        snapshot,
      });
    },
    fireWillExecute: async (data, signal) => {
      await toolExecutorHook(hooks).beforeExecute?.(decisionContextOf({
        ...data,
        toolCalls: [data.toolCall],
        signal,
      }));
    },
  };
}

function decisionContextOf(
  context: TestToolHookContext | PermissionPolicyContext,
): AgentToolDecisionContext {
  return {
    call: context.toolCall,
    taskId: 'stub-task',
    args: context.args,
    context: {
      origin: 'origin' in context ? context.origin : 'loop',
      turnId: context.turnId,
      trace: context.trace,
    },
    signal: context.signal,
    prepared: context.execution,
    defer: () => {},
  };
}

function resultDataOfReturn(result: ToolReturn): AgentToolResultData {
  return {
    output: result.content.every((part) => part.type === 'text')
      ? result.content.map((part) => part.type === 'text' ? part.text : '').join('\n')
      : result.content,
    isError: result.outcome === 'failed' ? true : undefined,
  };
}
