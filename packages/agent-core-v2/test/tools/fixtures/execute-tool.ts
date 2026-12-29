import type { ContentPart, ToolCall } from '@moonshot-ai/core/llm/message';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ExecutableTool as CoreExecutableTool,
  ToolExecuteContext,
  ToolExecutionHandler,
  ToolPreparation,
  ToolPrepareContext,
  ToolResult,
  ToolReturn,
  ToolStoppingContext,
} from '@moonshot-ai/core/tool/types';
import type {
  AgentCoreTool,
  AgentToolContext,
  AgentToolFields,
} from '#/agent/toolExecutor/toolExecutor';
import {
  stopPreparedTool,
  type AgentToolPrepared,
  type PreparedToolStop,
} from '#/agent/toolExecutor/toolPrepared';
import {
  openFieldsFromResultData,
  toolResultDataToReturn,
  type AgentToolResultData,
} from '#/agent/toolExecutor/toolResult';
import type { ToolResultSpill } from '#/tool/toolContract';
import type { ToolResultLimiter } from '@moonshot-ai/core/tool/result-limit';

export type TestNativeToolContext<Input> = Partial<AgentToolContext> & {
  readonly args: Input;
  readonly toolCallId?: string;
  readonly turnId?: number;
  readonly signal?: AbortSignal;
};

export function executeTool<Input, TPrepared = AgentToolPrepared>(
  tool: CoreExecutableTool<Input, AgentToolContext, AgentToolFields, TPrepared>,
  context: TestNativeToolContext<Input>,
): Promise<ToolResult> {
  return startNativeTool(tool, context).wait();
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

export interface StubNativeToolPrepared extends AgentToolPrepared {
  readonly stop?: ((stop: PreparedToolStop) => void) | undefined;
}

export interface StubNativeToolDefinition<Input> {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: Record<string, unknown>;
  readonly deferred?: true;
  readonly resultLimiter?: ToolResultLimiter;
  readonly approvalRule?: string;
  readonly prepared?: StubNativeToolPrepared | ((args: Input) => StubNativeToolPrepared);
  readonly prepare?: (
    context: ToolPrepareContext<Input, AgentToolContext>,
  ) => ToolPreparation<StubNativeToolPrepared> | Promise<ToolPreparation<StubNativeToolPrepared>>;
  readonly stopping?: (context: ToolStoppingContext<AgentToolFields, StubNativeToolPrepared>) => void;
  execute(
    ctx: ToolExecuteContext<Input, AgentToolContext, AgentToolFields, StubNativeToolPrepared>,
  ): AgentToolResultData | ToolReturn | Promise<AgentToolResultData | ToolReturn>;
}

export function stubNativeTool<Input = unknown>(
  definition: StubNativeToolDefinition<Input>,
): AgentCoreTool<Input, StubNativeToolPrepared> {
  return {
    name: definition.name,
    description: definition.description ?? definition.name,
    parameters: definition.parameters ?? { type: 'object', properties: {}, additionalProperties: true },
    ...(definition.deferred === true ? { deferred: true } : {}),
    ...(definition.resultLimiter === undefined ? {} : { resultLimiter: definition.resultLimiter }),
    prepare: (context) => {
      if (definition.prepare !== undefined) return definition.prepare(context);
      const prepared = typeof definition.prepared === 'function'
        ? definition.prepared(context.args)
        : definition.prepared ?? { approvalRule: definition.approvalRule ?? definition.name };
      return { type: 'execute', prepared };
    },
    execute: async (ctx) => {
      const returned = await definition.execute(ctx);
      if ('content' in returned) return returned;
      ctx.set({ ...openFieldsFromResultData(returned) });
      return toolResultDataToReturn({ ...returned, note: undefined }, definition.name);
    },
    stopping: definition.stopping ?? stopPreparedTool,
  };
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
