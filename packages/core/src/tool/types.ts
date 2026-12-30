import type { ContentPart, ToolCall, ToolDescription } from '#/llm/message';
import type { ToolResultLimiter } from '#/tool/result-limit';

export type { ToolCall, ToolDescription };

export type ToolPhase =
  | 'resolve'
  | 'parse'
  | 'starting'
  | 'validate'
  | 'permitting'
  | 'before-execute'
  | 'execute'
  | 'after-execute';

export type ToolFailureType = 'error' | 'timeout' | 'rejected' | 'invalid' | 'resolve' | 'output' | 'unknown';

export type ToolAbortType = 'stopped' | 'abandoned';

export interface ToolFailure {
  readonly outcome: 'failed';
  readonly type: ToolFailureType;
  readonly phase: ToolPhase;
  readonly reason: string;
  readonly data?: unknown;
}

export interface ToolAbort {
  readonly outcome: 'aborted';
  readonly type: ToolAbortType;
  readonly phase: ToolPhase;
  readonly reason: string;
  readonly data?: unknown;
}

export type ToolError = ToolFailure | ToolAbort;

export type ToolOutcome =
  | { readonly type: 'success' }
  | { readonly type: 'failed'; readonly error: ToolFailure }
  | { readonly type: 'aborted'; readonly error: ToolAbort };

export interface ToolResult {
  readonly toolCallId: string;
  readonly content: ContentPart[];
  readonly outcome: ToolOutcome;
  readonly durationMs?: number;
  readonly stopTurn?: boolean;
  readonly stopTurnReason?: string;
  readonly note?: string;
}

export type ToolReturn =
  | { readonly content: ContentPart[]; readonly outcome?: 'success'; readonly stopTurn?: boolean; readonly stopTurnReason?: string; readonly durationMs?: number }
  | {
      readonly content: ContentPart[];
      readonly outcome: 'failed';
      readonly subtype?: 'error' | 'timeout';
      readonly reason: string;
      readonly data?: unknown;
      readonly durationMs?: number;
      readonly stopTurn?: boolean;
      readonly stopTurnReason?: string;
    };

export interface ToolAcknowledgement {
  readonly content: ContentPart[];
  readonly brief?: string;
}

export interface ToolDetachAck extends ToolAcknowledgement {
  readonly detached: true;
  readonly taskId: string;
  readonly toolCallId: string;
}

export type ToolExecutionResponse = ToolResult | ToolDetachAck;

export interface ToolOutputSnapshot {
  readonly totalBytes: number;
  readonly preview: string;
  readonly truncated: boolean;
  readonly path?: string;
  readonly error?: string;
}

export interface ToolOutput {
  readonly closed?: boolean;
  append(chunk: string): number | undefined;
  onAppend?(listener: (chunk: string, offset: number) => void): () => void;
  follow?(startOffset: number | (() => number | undefined), listener: (chunk: string, offset: number) => void): () => void;
  preview(maxBytes?: number): ToolOutputSnapshot;
  read(offset: number, maxBytes: number): Promise<string>;
  flush(): Promise<void>;
  drain?(): Promise<void>;
  close(): Promise<void>;
  error(): string | undefined;
}

export interface ToolOutputStore {
  open(taskId: string): ToolOutput;
  openExternalFile?(taskId: string): ToolOutput;
}

export interface ExternalToolOutput {
  readonly emit: (text: string, offset: number) => void;
  readonly follow?: (startOffset: number | (() => number | undefined), listener: (chunk: string, offset: number) => void) => () => void;
  readonly drain: () => Promise<void>;
}

export interface ToolTimeSpan {
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly elapsedMs: number;
}

export interface ToolTiming {
  readonly total: ToolTimeSpan;
  readonly execute: ToolTimeSpan | null;
}

export type ToolExecutionStatus = 'running' | 'stopping' | 'success' | 'failed' | 'aborted';

export interface ToolExecutionSnapshot<TFields extends object = object, TPrepared = unknown> {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  readonly status: ToolExecutionStatus;
  readonly phase: ToolPhase;
  readonly args: unknown;
  readonly timing: ToolTiming;
  readonly detached: boolean;
  readonly fields: Readonly<Partial<TFields>>;
  readonly prepared?: TPrepared;
  readonly result?: ToolResult;
  readonly error?: ToolError;
  readonly stopReason?: string;
  readonly outputError?: string;
}

export interface ToolView<TFields extends object = object, TPrepared = unknown> {
  snapshot(): ToolExecutionSnapshot<TFields, TPrepared>;
  output(maxPreviewBytes?: number): ToolOutputSnapshot;
  fields(): Readonly<Partial<TFields>>;
}

export interface ToolPrepareContext<TArgs = unknown, TContext = unknown> {
  readonly call: ToolCall;
  readonly taskId: string;
  readonly args: TArgs;
  readonly context: TContext;
  readonly signal: AbortSignal;
}

export interface ToolDecisionContext<TArgs = unknown, TContext = unknown, TPrepared = unknown>
  extends ToolPrepareContext<TArgs, TContext> {
  readonly prepared: TPrepared;
  defer(release: () => void): void;
}

export type ToolAbandonHandler = (reason: unknown) => {
  readonly result: ToolReturn;
  readonly appendOutput?: string;
} | undefined;

export interface ToolExecuteContext<
  TArgs = unknown,
  TContext = unknown,
  TFields extends object = object,
  TPrepared = unknown,
> extends ToolDecisionContext<TArgs, TContext, TPrepared>, ToolView<TFields, TPrepared> {
  detach(reason?: unknown, acknowledgement?: ToolAcknowledgement): ToolDetachAck | undefined;
  onDetach(acknowledge: (reason: unknown) => ToolAcknowledgement): void;
  onAbandon?(handler: ToolAbandonHandler): void;
  write(text: string): number | undefined;
  useOutputFile(): ExternalToolOutput | undefined;
  flush(): Promise<void>;
  set(fields: Partial<TFields>): void;
}

export interface ToolStoppingContext<TFields extends object = object, TPrepared = unknown>
  extends ToolView<TFields, TPrepared> {
  readonly reason: unknown;
  readonly abandon: (result?: ToolReturn, durationMs?: number) => void;
  defer(release: () => void): void;
}

export interface AfterExecuteHookContext<TArgs = unknown, TContext = unknown, TPrepared = unknown>
  extends ToolDecisionContext<TArgs, TContext, TPrepared> {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly result: ToolResult;
  set(fields: Record<string, unknown>): void;
}

export type ToolHandlerEvent<TFields extends object = object, TPrepared = unknown> =
  | {
      readonly type: 'change';
      readonly previous: ToolExecutionSnapshot<TFields, TPrepared>;
      readonly snapshot: ToolExecutionSnapshot<TFields, TPrepared>;
    }
  | { readonly type: 'output'; readonly offset: number; readonly text: string };

export class ToolTimeoutError extends Error {
  override readonly name = 'ToolTimeoutError';

  constructor(readonly timeoutMs: number) {
    super(`Tool wait timed out after ${String(timeoutMs)}ms`);
  }
}

export interface ToolExecutionHandler<TFields extends object = object, TPrepared = unknown>
  extends ToolView<TFields, TPrepared>, PromiseLike<ToolExecutionResponse> {
  readonly taskId: string;
  wait(timeoutMs?: number, signal?: AbortSignal): Promise<ToolResult>;
  stop(reason?: unknown): Promise<ToolResult>;
  detach(reason?: unknown, acknowledgement?: ToolAcknowledgement): ToolDetachAck | undefined;
  release(): void;
  observe(listener: (event: ToolHandlerEvent<TFields, TPrepared>) => void): () => void;
}

export type ToolExecutionEvent<TFields extends object = object, TPrepared = unknown, TContext = unknown> = {
  readonly call: ToolCall;
  readonly context: TContext;
  readonly handler: ToolExecutionHandler<TFields, TPrepared>;
} & ({ readonly type: 'created' } | ToolHandlerEvent<TFields, TPrepared>);

export interface ToolExecutorHook<TContext = unknown, TPrepared = unknown> {
  validating?(
    context: Readonly<ToolPrepareContext<any, TContext>>,
  ): ToolDecision | void | Promise<ToolDecision | void>;
  starting?(
    context: Readonly<ToolDecisionContext<any, TContext, TPrepared>>,
  ): ToolStartingDecision | void | Promise<ToolStartingDecision | void>;
  permitting?(
    context: Readonly<ToolDecisionContext<any, TContext, TPrepared>>,
  ): ToolCallRejection | void | Promise<ToolCallRejection | void>;
  beforeExecute?(context: Readonly<ToolDecisionContext<any, TContext, TPrepared>>): void | Promise<void>;
  confirming?: ToolPermitHook<TContext, TPrepared>;
  afterExecute?(
    context: Readonly<AfterExecuteHookContext<any, TContext, TPrepared>>,
  ): ToolResult | void | Promise<ToolResult | void>;
  observe?(event: Readonly<ToolExecutionEvent<any, TPrepared, TContext>>): void;
}

export type ToolArgsRewriteHook<TContext = unknown> = NonNullable<ToolExecutorHook<TContext>['validating']>;

export type ToolPermitHook<TContext = unknown, TPrepared = unknown> = (
  context: Readonly<ToolDecisionContext<unknown, TContext, TPrepared>>,
) => ToolCallRejection | void | Promise<ToolCallRejection | void>;

export type ToolResultSettleHook<TContext = unknown, TPrepared = unknown> = NonNullable<
  ToolExecutorHook<TContext, TPrepared>['afterExecute']
>;

export interface ToolCallRewrite {
  readonly args: unknown;
}

export interface ToolCallRejection {
  readonly reject: string;
  readonly data?: unknown;
  readonly result?: ToolReturn;
}

export type ToolDecision = ToolCallRewrite | ToolCallRejection;

export type ToolStartingDecision = ToolCallRejection;

export interface ToolExecutorPolicy<TContext = unknown, TPrepared = unknown> {
  readonly outputStore?: ToolOutputStore;
  readonly stopGraceMs?: number;
  readonly hook?: ToolExecutorHook<TContext, TPrepared>;
  readonly renderError?: (call: ToolCall, error: ToolError) => ContentPart[];
  readonly detached?: (
    call: ToolCall,
    snapshot: ToolExecutionSnapshot<any, TPrepared>,
    reason: unknown,
  ) => ToolAcknowledgement;
}

export type ToolExecute<TArgs = unknown, TContext = unknown, TFields extends object = object, TPrepared = unknown> = (
  context: ToolExecuteContext<TArgs, TContext, TFields, TPrepared>,
) => ToolReturn | Promise<ToolReturn>;

export type ToolPreparation<TPrepared> =
  | { readonly type: 'execute'; readonly prepared: TPrepared }
  | { readonly type: 'synthetic'; readonly prepared: TPrepared; readonly result: ToolReturn };

export interface ExecutableTool<TArgs = unknown, TContext = unknown, TFields extends object = object, TPrepared = undefined>
  extends ToolDescription {
  readonly resultLimiter?: ToolResultLimiter;
  prepare?(
    context: ToolPrepareContext<TArgs, TContext>,
  ): ToolPreparation<TPrepared> | Promise<ToolPreparation<TPrepared>>;
  execute?: ToolExecute<TArgs, TContext, TFields, TPrepared>;
  stopping?(context: ToolStoppingContext<TFields, TPrepared>): void;
}
