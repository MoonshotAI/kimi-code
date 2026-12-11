import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { BugIndicatingError } from '#/errors';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type {
  ExecutableTool as LegacyExecutableTool,
  ExecutableToolContext,
  ExecutableToolResult,
  RunnableToolExecution,
  ToolAccesses,
  ToolExecutionOrigin,
  ToolUpdate,
} from '#/tool/toolContract';

import { textToolContent } from './tool-executor';
import type {
  ExecutableTool,
  ToolExecuteContext,
  ToolExecutionSnapshot,
  ToolPreparation,
  ToolPrepareContext,
  ToolReturn,
  ToolStoppingContext,
} from './types';

const LEGACY_ABORT_GRACE_MS = 2_000;

export interface LegacyToolFields {
  [key: string]: unknown;
  status?: string;
  statusReplace?: boolean;
  progress?: {
    text?: string;
    percent?: number;
    replace?: boolean;
  };
}

export type LegacyToolAgentContext = Omit<
  ExecutableToolContext,
  'origin' | 'toolCallId' | 'signal' | 'detach' | 'onUpdate'
> & {
  readonly origin: ToolExecutionOrigin;
  readonly step?: number;
};

interface LegacyToolPreparationMetadata {
  hasResult?: true;
  brief?: string;
  note?: string;
  isError?: boolean;
  spill?: ExecutableToolResult['spill'];
  spillExempt?: boolean;
  truncated?: boolean;
}

export type LegacyToolPreparation =
  | ({
      readonly kind: 'execute';
      readonly execution: RunnableToolExecution;
      readonly accesses?: ToolAccesses;
      readonly display?: ToolInputDisplay;
      readonly description?: string;
      readonly approvalRule: string;
      readonly matchesRule?: (ruleArgs: string) => boolean;
      startedAt?: number;
      durationMs?: number;
      cancellation?: {
        timer?: ReturnType<typeof setTimeout>;
      };
      onExecuted?: () => void;
    } & LegacyToolPreparationMetadata)
  | ({
      readonly kind: 'synthetic';
      readonly durationMs: 0;
    } & LegacyToolPreparationMetadata);

export function legacyToolDurationMs(
  snapshot: ToolExecutionSnapshot<LegacyToolFields, LegacyToolPreparation>,
): number {
  return snapshot.prepared?.durationMs ?? 0;
}

export class LegacyExecutableToolAdapter<Input = unknown>
  implements ExecutableTool<Input, LegacyToolAgentContext, LegacyToolFields, LegacyToolPreparation> {
  constructor(
    readonly legacy: LegacyExecutableTool<Input>,
    private readonly now: () => number = Date.now,
  ) {}

  get name(): string {
    return this.legacy.name;
  }

  get description(): string {
    return this.legacy.description;
  }

  get parameters(): Record<string, unknown> {
    return this.legacy.parameters;
  }

  get deferred(): true | undefined {
    return this.legacy.deferred;
  }

  async prepare(
    context: ToolPrepareContext<Input, LegacyToolAgentContext>,
  ): Promise<ToolPreparation<LegacyToolPreparation>> {
    const execution = await this.legacy.resolveExecution(context.args);
    if (!('execute' in execution)) {
      const result = coerceLegacyResult(execution, this.name);
      return {
        type: 'synthetic',
        prepared: { kind: 'synthetic', durationMs: 0, ...legacyResultMetadata(result) },
        result: { ...legacyResult(result, this.name), durationMs: 0 },
      };
    }
    return {
      type: 'execute',
      prepared: {
        kind: 'execute',
        execution,
        accesses: execution.accesses,
        display: execution.display,
        description: execution.description,
        approvalRule: execution.approvalRule,
        matchesRule: execution.matchesRule,
        cancellation: {},
      },
    };
  }

  async execute(
    context: ToolExecuteContext<Input, LegacyToolAgentContext, LegacyToolFields, LegacyToolPreparation>,
  ): Promise<ToolReturn> {
    const prepared = context.prepared;
    if (prepared.kind === 'synthetic') {
      throw new BugIndicatingError('Synthetic tool preparation cannot execute');
    }
    const execution = prepared.execution;
    const startedAt = this.now();
    prepared.startedAt = startedAt;
    const legacyContext: ExecutableToolContext = {
      ...context.context,
      toolCallId: context.call.id,
      signal: context.signal,
      detach: (text, brief) => {
        context.onDetach(() => ({ content: textToolContent(text), brief }));
        context.detach(text);
      },
      onDetach: (acknowledge) => context.onDetach(acknowledge),
      onUpdate: (update) => this.update(context, update),
      taskId: context.taskId,
      write: (text) => context.write(text),
      useOutputFile: () => context.useOutputFile(),
      set: (fields) => context.set(fields),
    };
    try {
      let result: unknown;
      try {
        result = await execution.execute(legacyContext);
        prepared.durationMs ??= Math.max(0, this.now() - startedAt);
      } finally {
        prepared.durationMs ??= Math.max(0, this.now() - startedAt);
        const onExecuted = prepared.onExecuted;
        prepared.onExecuted = undefined;
        onExecuted?.();
      }
      const coerced = coerceLegacyResult(result, this.name);
      Object.assign(prepared, legacyResultMetadata(coerced));
      return { ...legacyResult(coerced, this.name), durationMs: prepared.durationMs };
    } finally {
      prepared.durationMs ??= Math.max(0, this.now() - startedAt);
      const cancellation = prepared.cancellation;
      if (cancellation?.timer !== undefined) {
        clearTimeout(cancellation.timer);
        cancellation.timer = undefined;
      }
    }
  }

  stopping(context: ToolStoppingContext<LegacyToolFields, LegacyToolPreparation>): void {
    const prepared = context.snapshot().prepared;
    if (prepared?.kind !== 'execute') {
      context.abandon(undefined, prepared?.durationMs ?? 0);
      return;
    }
    prepared.execution.stopping?.({
      reason: context.reason,
      abandon: (result) => {
        context.abandon(
          result === undefined ? undefined : legacyResult(result, this.name),
          this.measure(prepared),
        );
      },
    });
    const cancellation = prepared.cancellation ??= {};
    cancellation.timer = setTimeout(() => {
      cancellation.timer = undefined;
      context.abandon(undefined, this.measure(prepared));
    }, LEGACY_ABORT_GRACE_MS);
  }

  private measure(prepared: Extract<LegacyToolPreparation, { kind: 'execute' }>): number {
    prepared.durationMs ??= prepared.startedAt === undefined
      ? 0
      : Math.max(0, this.now() - prepared.startedAt);
    return prepared.durationMs;
  }

  private update(
    context: ToolExecuteContext<Input, LegacyToolAgentContext, LegacyToolFields, LegacyToolPreparation>,
    update: ToolUpdate,
  ): void {
    if (update.fields !== undefined) context.set(update.fields);
    switch (update.kind) {
      case 'stdout':
      case 'stderr':
        context.write(update.text ?? '');
        return;
      case 'status':
        context.set({ status: update.text, statusReplace: update.replace });
        return;
      case 'progress':
        context.set({
          progress: { text: update.text, percent: update.percent, replace: update.replace },
        });
        return;
      case 'custom':
        return;
    }
  }
}

function legacyResultMetadata(result: ExecutableToolResult): LegacyToolPreparationMetadata {
  const brief = (result as { brief?: unknown }).brief;
  return {
    hasResult: true,
    ...(typeof brief === 'string' ? { brief } : {}),
    ...(typeof result.note === 'string' ? { note: result.note } : {}),
    ...(result.isError === undefined ? {} : { isError: result.isError }),
    ...(result.spill === undefined ? {} : { spill: result.spill }),
    ...(result.spillExempt === undefined ? {} : { spillExempt: result.spillExempt }),
    ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
  };
}

function coerceLegacyResult(value: unknown, toolName: string): ExecutableToolResult {
  if (value === null || value === undefined) {
    return { output: `Tool "${toolName}" returned no result.`, isError: true };
  }
  if (typeof value !== 'object') {
    return {
      output: `Tool "${toolName}" returned a ${typeof value} instead of a tool result.`,
      isError: true,
    };
  }
  const candidate = value as { output?: unknown };
  if (typeof candidate.output !== 'string' && !Array.isArray(candidate.output)) {
    return {
      output: `Tool "${toolName}" returned a result with a missing or malformed "output" field.`,
      isError: true,
    };
  }
  return value as ExecutableToolResult;
}

function legacyResult(result: ExecutableToolResult, toolName: string): ToolReturn {
  const output: ContentPart[] = typeof result.output === 'string'
    ? textToolContent(result.output)
    : result.output;
  const content: ContentPart[] = typeof result.note === 'string'
    ? [...output, { type: 'text', text: result.note }]
    : output;
  const stop = {
    ...(result.stopTurn === true ? { stopTurn: true as const } : {}),
    ...(result.stopTurnReason === undefined ? {} : { stopTurnReason: result.stopTurnReason }),
  };
  if (result.isError === true) {
    return {
      content,
      outcome: 'failed',
      reason: contentText(content) || `Tool "${toolName}" returned an error.`,
      ...stop,
    };
  }
  return { content, outcome: 'success', ...stop };
}

export { legacyResult as toLegacyToolReturn };

function contentText(content: readonly ContentPart[]): string {
  return content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}
