import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type {
  AfterExecuteHookContext,
  ToolAbort,
  ToolExecutionSnapshot,
  ToolPreparation,
  ToolResult,
  ToolReturn,
  ToolStoppingContext,
  ToolView,
} from '@moonshot-ai/core/tool/types';
import type { ToolAccesses, ToolResultSpill } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';
import type { AgentToolResultData } from './toolResult';

export interface AgentToolPrepared {
  interruptionResult?: (abort: ToolAbort) => AgentToolResultData | undefined;
  readonly accesses?: ToolAccesses | undefined;
  readonly concurrencySafe?: boolean | undefined;
  readonly display?: ToolInputDisplay | undefined;
  readonly description?: string | undefined;
  readonly approvalRule?: string | undefined;
  readonly readOnlyHint?: true | undefined;
  readonly matchesRule?: ((ruleArgs: string) => boolean) | undefined;
}

export type AgentToolPreparation = AgentToolPrepared | undefined;

export interface AgentToolResultFields {
  readonly note?: string;
  readonly brief?: string;
  readonly isError?: boolean;
  readonly spill?: ToolResultSpill;
  readonly spillExempt?: true;
  readonly truncated?: boolean;
}

export interface AgentToolExecutionMetadata {
  readonly accesses?: ToolAccesses | undefined;
  readonly concurrencySafe?: boolean | undefined;
  readonly display?: ToolInputDisplay | undefined;
  readonly description?: string | undefined;
  readonly approvalRule: string;
  readonly matchesRule?: ((ruleArgs: string) => boolean) | undefined;
}

export interface AgentToolUpdate {
  readonly kind: 'stdout' | 'stderr' | 'progress' | 'status' | 'custom';
  readonly text?: string | undefined;
  readonly percent?: number | undefined;
  readonly replace?: boolean | undefined;
  readonly fields?: Readonly<Record<string, unknown>> | undefined;
}

export function textToolReturn(
  text: string,
  stop?: { readonly stopTurn?: boolean; readonly stopTurnReason?: string },
): ToolReturn {
  return { content: textToolContent(text), ...stop };
}

export function okTextToolReturn(
  ctx: { set(fields: Partial<AgentToolResultFields>): void },
  text: string,
  stop?: { readonly stopTurn?: boolean; readonly stopTurnReason?: string },
): ToolReturn {
  ctx.set({ isError: false });
  return textToolReturn(text, stop);
}

export function failedToolReturn(message: string): ToolReturn {
  return { content: textToolContent(message), outcome: 'failed', reason: message };
}

export function contentToolReturn(
  output: string | readonly ContentPart[],
  stop?: { readonly stopTurn?: boolean; readonly stopTurnReason?: string },
): ToolReturn {
  return { content: typeof output === 'string' ? textToolContent(output) : [...output], ...stop };
}

export function failedContentToolReturn(
  output: string | readonly ContentPart[],
  fallbackReason = 'Tool returned an error.',
): ToolReturn {
  const content = typeof output === 'string' ? textToolContent(output) : [...output];
  const reason = content
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  return { content, outcome: 'failed', reason: reason || fallbackReason };
}

export function applyToolUpdate(
  ctx: { set(fields: Record<string, unknown>): void; write(text: string): unknown },
  update: AgentToolUpdate,
): void {
  if (update.fields !== undefined) ctx.set(update.fields);
  switch (update.kind) {
    case 'stdout':
    case 'stderr':
      ctx.write(update.text ?? '');
      return;
    case 'status':
      ctx.set({ status: update.text, statusReplace: update.replace });
      return;
    case 'progress':
      ctx.set({ progress: { text: update.text, percent: update.percent, replace: update.replace } });
      return;
    case 'custom':
      return;
  }
}

export function syntheticToolFailure<TPrepared>(
  message: string,
  prepared: TPrepared,
): ToolPreparation<TPrepared> {
  return { type: 'synthetic', prepared, result: failedToolReturn(message) };
}

export function toolExecutionDurationMs(view: ToolView): number {
  return view.snapshot().timing.execute?.elapsedMs ?? 0;
}

export function timedToolReturn(view: ToolView, result: ToolReturn): ToolReturn {
  return { ...result, durationMs: toolExecutionDurationMs(view) };
}

export function abandonTimedTool(
  context: ToolStoppingContext,
  result?: ToolReturn,
): void {
  context.abandon(result, toolExecutionDurationMs(context));
}

export interface PreparedToolStop {
  readonly reason: unknown;
  readonly abandon: (result?: ToolReturn) => void;
}

export function stopPreparedTool<
  TFields extends object,
  TPrepared extends { readonly stop?: (stop: PreparedToolStop) => void } | undefined,
>(context: ToolStoppingContext<TFields, TPrepared>): void {
  const prepared = context.snapshot().prepared;
  if (prepared === undefined) {
    abandonTimedTool(context);
    return;
  }
  prepared.stop?.({
    reason: context.reason,
    abandon: (result) => abandonTimedTool(context, result),
  });
}

const defaultedExecutionMetadata = new WeakMap<AgentToolPrepared, AgentToolExecutionMetadata>();

export function toolExecutionMetadata(
  prepared: AgentToolPreparation,
  toolName: string,
): AgentToolExecutionMetadata | undefined {
  if (prepared === undefined) return { approvalRule: toolName };
  if (typeof prepared.approvalRule === 'string') return prepared as AgentToolExecutionMetadata;
  const cached = defaultedExecutionMetadata.get(prepared);
  if (cached !== undefined) return cached;
  const metadata: AgentToolExecutionMetadata = { ...prepared, approvalRule: toolName };
  defaultedExecutionMetadata.set(prepared, metadata);
  return metadata;
}

export function hasSettledToolResult(result: ToolResult): boolean {
  if (result.outcome.type === 'success') return true;
  return result.outcome.type === 'failed' &&
    result.outcome.error.phase === 'execute' &&
    result.outcome.error.type !== 'unknown';
}

export function isSyntheticToolResult(
  snapshot: ToolExecutionSnapshot<Record<string, unknown>> | undefined,
  result: ToolResult,
): boolean {
  if (snapshot === undefined || snapshot.timing.execute !== null) return false;
  return hasSettledToolResult(result);
}

export function nativeToolDurationMs(
  snapshot: ToolExecutionSnapshot<Record<string, unknown>> | undefined,
  result: ToolResult,
): number | undefined {
  if (result.durationMs !== undefined) return result.durationMs;
  if (!hasSettledToolResult(result)) return undefined;
  if (isSyntheticToolResult(snapshot, result)) return 0;
  return snapshot?.timing.execute?.elapsedMs ?? 0;
}

export function telemetryToolDurationMs(snapshot: ToolExecutionSnapshot<Record<string, unknown>>): number {
  return snapshot.result?.durationMs ?? snapshot.timing.execute?.elapsedMs ?? 0;
}

export function settledToolNote(
  snapshot: ToolExecutionSnapshot<Record<string, unknown>> | undefined,
): string | undefined {
  if (snapshot === undefined) return undefined;
  const note = snapshot.fields['note'];
  return typeof note === 'string' ? note : undefined;
}

export function settledToolIsError(
  snapshot: ToolExecutionSnapshot<Record<string, unknown>> | undefined,
): boolean | undefined {
  if (snapshot === undefined) return undefined;
  const isError = snapshot.fields['isError'];
  return typeof isError === 'boolean' ? isError : undefined;
}

export function settledToolOpenFields(
  snapshot: ToolExecutionSnapshot<Record<string, unknown>> | undefined,
  result: ToolResult,
): AgentToolResultFields {
  if (snapshot === undefined || !hasSettledToolResult(result)) return {};
  const fields = snapshot.fields;
  const note = fields['note'];
  const brief = fields['brief'];
  const isError = fields['isError'];
  const spill = fields['spill'];
  const truncated = fields['truncated'];
  return {
    ...(typeof note === 'string' ? { note } : {}),
    ...(typeof brief === 'string' ? { brief } : {}),
    ...(typeof isError === 'boolean' ? { isError } : {}),
    ...(typeof spill === 'object' && spill !== null ? { spill: spill as ToolResultSpill } : {}),
    ...(fields['spillExempt'] === true ? { spillExempt: true as const } : {}),
    ...(typeof truncated === 'boolean' ? { truncated } : {}),
  };
}

const RESULT_TOOL_FIELD_KEYS: ReadonlySet<string> = new Set([
  'note',
  'brief',
  'isError',
  'spill',
  'spillExempt',
  'truncated',
]);

export function progressToolFields(
  fields: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== undefined && !RESULT_TOOL_FIELD_KEYS.has(key)),
  );
}

export function writeSettledOpenFields(
  context: AfterExecuteHookContext,
  fields: AgentToolResultFields,
): void {
  const update: Record<string, unknown> = {};
  if (fields.note !== undefined || context.fields['note'] !== undefined) update['note'] = fields.note;
  if (fields.brief !== undefined || context.fields['brief'] !== undefined) update['brief'] = fields.brief;
  if (fields.isError !== undefined || context.fields['isError'] !== undefined) update['isError'] = fields.isError;
  if (fields.spill !== undefined || context.fields['spill'] !== undefined) update['spill'] = fields.spill;
  if (fields.spillExempt !== undefined || context.fields['spillExempt'] !== undefined) {
    update['spillExempt'] = fields.spillExempt;
  }
  if (fields.truncated !== undefined || context.fields['truncated'] !== undefined) {
    update['truncated'] = fields.truncated;
  }
  if (Object.keys(update).length > 0) context.set(update);
}
