import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ExecutableTool as CoreExecutableTool,
  ToolExecutionHandler,
  ToolPreparation,
  ToolResult,
} from '@moonshot-ai/core/tool/types';
import type {
  AgentToolContext,
  AgentToolFields,
  NativeAgentTool,
} from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { PathSecurityError } from '#/tool/path-access';
import {
  isLegacyExecutableTool,
  type ExecutableTool,
  type ExecutableToolContext,
  type ExecutableToolResult,
  type RegisteredTool,
  type ToolExecution,
  type ToolResultSpill,
} from '#/tool/toolContract';

export type TestExecutableToolContext<Input> = ExecutableToolContext & {
  readonly args: Input;
};

export type TestNativeToolContext<Input> = Partial<AgentToolContext> & {
  readonly args: Input;
  readonly toolCallId?: string;
  readonly turnId?: number;
  readonly signal?: AbortSignal;
};

export function executeTool<Input>(
  tool: ExecutableTool<Input>,
  context: TestExecutableToolContext<Input>,
): Promise<ExecutableToolResult>;
export function executeTool<Input, TPrepared = AgentToolPrepared>(
  tool: NativeAgentTool<Input, TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<ToolResult>;
export async function executeTool<Input>(
  tool: RegisteredTool,
  context: TestExecutableToolContext<Input> | TestNativeToolContext<Input>,
): Promise<ExecutableToolResult | ToolResult> {
  if (!isLegacyExecutableTool(tool)) {
    return startNativeTool(tool, context as TestNativeToolContext<Input>).wait();
  }
  const { args, ...executionContext } = context as TestExecutableToolContext<Input>;
  let execution: ToolExecution;
  try {
    const resolved = tool.resolveExecution(args);
    execution = isPromiseLike(resolved) ? await resolved : resolved;
  } catch (error) {
    const output =
      error instanceof PathSecurityError
        ? error.message
        : `Tool "${tool.name}" failed to resolve execution: ${
            error instanceof Error ? error.message : String(error)
          }`;
    return { isError: true, output };
  }
  if (execution.isError === true) return execution;
  return execution.execute(executionContext);
}

export function startNativeTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  context: TestNativeToolContext<Input>,
): ToolExecutionHandler<AgentToolFields, TPrepared> {
  const { args, toolCallId = 'test-call', turnId = 0, signal, ...rest } = context;
  const executor = new ToolExecutor<AgentToolContext>([tool]);
  const handler = executor.execute(nativeToolCall(tool.name, toolCallId, args), {
    origin: 'loop',
    ...rest,
    turnId,
  }) as ToolExecutionHandler<AgentToolFields, TPrepared>;
  if (signal === undefined) return handler;
  const onAbort = (): void => {
    void handler.stop(signal.reason);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  void handler.wait().finally(() => {
    signal.removeEventListener('abort', onAbort);
  });
  return handler;
}

export async function prepareNativeTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  args: Input,
  context: Partial<AgentToolContext> & { readonly toolCallId?: string; readonly signal?: AbortSignal } = {},
): Promise<ToolPreparation<TPrepared> | undefined> {
  const { toolCallId = 'test-call', signal = new AbortController().signal, ...rest } = context;
  return tool.prepare?.({
    call: nativeToolCall(tool.name, toolCallId, args),
    taskId: `task-${tool.name.toLowerCase()}-test`,
    args,
    context: { origin: 'loop', turnId: 0, ...rest },
    signal,
  });
}

export interface NativeToolRunResult {
  readonly result: ToolResult;
  readonly fields: Readonly<Partial<AgentToolFields>>;
  readonly output: string | ContentPart[];
  readonly isError?: boolean;
  readonly note?: string;
  readonly brief?: string;
  readonly spill?: ToolResultSpill;
  readonly truncated?: boolean;
  readonly spillExempt?: true;
}

export async function runNativeTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<NativeToolRunResult> {
  const handler = startNativeTool(tool, context);
  const result = await handler.wait();
  const fields = handler.fields();
  const output = result.content.every((part) => part.type === 'text')
    ? result.content.map((part) => part.type === 'text' ? part.text : '').join('')
    : result.content;
  const isError = result.outcome.type !== 'success'
    ? true
    : typeof fields['isError'] === 'boolean' ? fields['isError'] : undefined;
  return {
    result,
    fields,
    output,
    ...(isError === undefined ? {} : { isError }),
    ...(typeof fields['note'] === 'string' ? { note: fields['note'] } : {}),
    ...(typeof fields['brief'] === 'string' ? { brief: fields['brief'] } : {}),
    ...(fields['spill'] !== undefined ? { spill: fields['spill'] } : {}),
    ...(typeof fields['truncated'] === 'boolean' ? { truncated: fields['truncated'] } : {}),
    ...(fields['spillExempt'] === true ? { spillExempt: true as const } : {}),
  };
}

export function runNativeToolUnchecked<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<NativeToolRunResult> {
  const unchecked = Object.create(tool, {
    parameters: { value: { type: 'object' } },
  }) as CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>;
  return runNativeTool(unchecked, context);
}

export async function executePreparedTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  preparation: ToolPreparation<TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<ToolResult> {
  return startNativeTool(pinToolPreparation(tool, preparation), context).wait();
}

export function runPreparedNativeTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  preparation: ToolPreparation<TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<NativeToolRunResult> {
  return runNativeTool(pinToolPreparation(tool, preparation), context);
}

function pinToolPreparation<Input, TPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  preparation: ToolPreparation<TPrepared>,
): CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared> {
  return Object.create(tool, {
    prepare: { value: () => preparation },
  }) as CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>;
}

export function toolResultText(result: { readonly content: readonly ContentPart[] }): string {
  return result.content.map((part) => part.type === 'text' ? part.text : '').join('');
}

function nativeToolCall(name: string, id: string, args: unknown): ToolCall {
  return { type: 'function', id, name, arguments: JSON.stringify(args ?? {}) };
}

function isPromiseLike(value: ToolExecution | Promise<ToolExecution>): value is Promise<ToolExecution> {
  return typeof (value as Promise<ToolExecution>).then === 'function';
}
