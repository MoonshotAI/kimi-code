import { createHash } from 'node:crypto';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { canonicalTelemetryArgs } from '#/_base/utils/canonical-args';
import { parseBooleanEnv } from '#/_base/utils/env';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolExecutorService, type ToolCallDupType } from '#/agent/toolExecutor/toolExecutor';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { LifecycleScope } from '#/app/scopes';
import type {
  ToolCallDedupDetectedEvent,
  ToolCallRepeatEvent,
  ToolCallRepeatHandoffEvent,
  ToolCallTurnRepeatEvent,
} from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import type { LLMRequestTrace } from '#/llm-adapter/contract/request-trace';
import { defineState } from '#/state/state';
import { parseToolCallArguments } from '#/tool/tool-args-parse';
import type { ContentPart } from '#human/llm/message';

import {
  IAgentToolDedupeService,
  REPEAT_BREAKER_STOP_REASON,
  type ToolDedupeResult,
} from './toolDedupe';
import {
  INITIAL_ABAB_STATE,
  evaluateAbabOscillation,
  stepBatchSignature,
  type AbabOscillationState,
} from './runawayPattern';

export const REPEAT_BREAKER_ENV = 'KIMI_CODE_REPEAT_BREAKER';

const REMINDER_TEXT_1 =
  '\n\n' +
  wrapSystemReminder(
    'The same tool call has been repeated several times in a row. ' +
      'Before making your next call, write one sentence stating what new information you expect it to produce. ' +
      'Then act on that sentence: if it names something this result does not already give you, choose the action that best provides it; otherwise, continue with the evidence you already have.',
  );

function makeReminderText2(repeatCount: number): string {
  return (
    '\n\n' +
    wrapSystemReminder(
      `The same tool call has now been issued ${String(repeatCount)} times in a row. ` +
        'Choose exactly one of the following and state your choice before acting:\n' +
        '(1) Falsification check: run the cheapest test that could conclusively disprove your current approach, if such a test exists.\n' +
        '(2) Missing input: tell the user precisely what information or decision you need to proceed, and ask for it.\n' +
        '(3) Conclude: deliver your best result based on the evidence already gathered, listing anything that remains uncertain.',
    )
  );
}

const REMINDER_TEXT_3 =
  '\n\n' +
  wrapSystemReminder(
    'Write your final response now, without any further tool calls. ' +
      'Cover: the current blocker, each approach you have tried and what it established, and the specific information or decision you need from the user to unblock progress. ' +
      'Text only.',
  );

const REPEAT_REMINDER_1_START = 3;
const REPEAT_REMINDER_2_START = 5;
const REPEAT_REMINDER_3_START = 8;
const REPEAT_FORCE_STOP_STREAK = 12;
const ABAB_REMINDER_1_START = 2;
const ABAB_REMINDER_2_START = 4;
const ABAB_FORCE_STOP_CYCLES = 6;

const ABAB_REMINDER_TEXT_1 =
  '\n\n' +
  wrapSystemReminder(
    'An alternating A/B tool-call cycle has been repeated across steps without breaking the loop. ' +
      'Stop alternating between these two actions: identify what assumption keeps failing, inspect a different source, or pivot to a falsification check before calling tools again.',
  );

function makeAbabReminderText2(cycleCount: number): string {
  return (
    '\n\n' +
    wrapSystemReminder(
      `The same alternating A/B tool-call cycle has now persisted for ${String(cycleCount)} checks in a row. ` +
        'Do not repeat either action again. Either state what missing input you need from the user or conclude directly with what you have established.',
    )
  );
}

const HANDOFF_VETO_TEXT =
  'This turn was ended by the repeat breaker after the same tool call was issued ' +
  `${String(REPEAT_FORCE_STOP_STREAK)} times in a row. This step accepts a text response only, ` +
  'so the tool call was not executed. Reply in text: the current blocker, what you tried, ' +
  'and what you need next.';

const HANDOFF_VETO_RESULT: ToolDedupeResult = {
  output: HANDOFF_VETO_TEXT,
  isError: true,
  stopTurn: true,
  stopTurnReason: REPEAT_BREAKER_STOP_REASON,
};

type HandoffPhase = 'idle' | 'pending' | 'active' | 'done';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function makeDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeKey(toolName: string, args: unknown): string {
  return `${toolName} ${canonicalTelemetryArgs(args)}`;
}

function argsHash(args: unknown): string {
  return createHash('sha256')
    .update(canonicalTelemetryArgs(args))
    .digest('hex')
    .slice(0, 8);
}

function callSignature(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

interface CheckedToolCall {
  readonly syntheticResult: ToolDedupeResult | null;
}

interface TurnCallRecord {
  count: number;
  lastStep: number;
}

function appendReminder(result: ToolDedupeResult, reminderText: string): ToolDedupeResult {
  const output = result.output;
  let newOutput: string | ContentPart[];
  if (typeof output === 'string') {
    newOutput = output + reminderText;
  } else {
    const arr: ContentPart[] = [...output];
    const last = arr.at(-1);
    if (last !== undefined && last.type === 'text') {
      arr[arr.length - 1] = { type: 'text', text: last.text + reminderText };
    } else {
      arr.push({ type: 'text', text: reminderText });
    }
    newOutput = arr;
  }
  const spill =
    result.spill !== undefined
      ? { ...result.spill, suffix: (result.spill.suffix ?? '') + reminderText }
      : undefined;
  return result.isError === true
    ? { ...result, output: newOutput, isError: true, spill }
    : { ...result, output: newOutput, spill };
}

function forceStopResult(result: ToolDedupeResult, reminderText: string): ToolDedupeResult {
  const withReminder = appendReminder(result, reminderText);
  return { ...withReminder, stopTurn: true, stopTurnReason: REPEAT_BREAKER_STOP_REASON };
}

const DEDUPE_PLACEHOLDER_RESULT: ToolDedupeResult = { output: '' };

export const toolDedupeStepCallsKey = defineState<string[]>('toolDedupe.stepCalls', () => []);
export const toolDedupeOriginalCallIndexKey = defineState<Map<string, number>>(
  'toolDedupe.originalCallIndex',
  () => new Map(),
);
export const toolDedupeSyntheticCallIdsKey = defineState<Set<string>>(
  'toolDedupe.syntheticCallIds',
  () => new Set(),
);
export const toolDedupeCallKeyByCallIdKey = defineState<Map<string, string>>(
  'toolDedupe.callKeyByCallId',
  () => new Map(),
);
export const toolDedupeConsecutiveKeyKey = defineState<string | null>(
  'toolDedupe.consecutiveKey',
  () => null,
);
export const toolDedupeConsecutiveCountKey = defineState<number>(
  'toolDedupe.consecutiveCount',
  () => 0,
);
export const toolDedupeActiveTurnIdKey = defineState<number | undefined>(
  'toolDedupe.activeTurnId',
  () => undefined as number | undefined,
);
export const toolDedupeActiveStepKey = defineState<number>('toolDedupe.activeStep', () => 0);
export const toolDedupeTurnCallRecordsKey = defineState<Map<string, TurnCallRecord>>(
  'toolDedupe.turnCallRecords',
  () => new Map(),
);
export const toolDedupeTurnRepeatCountKey = defineState<number>(
  'toolDedupe.turnRepeatCount',
  () => 0,
);
export const toolDedupeHandoffPhaseKey = defineState<HandoffPhase>(
  'toolDedupe.handoffPhase',
  () => 'idle' as HandoffPhase,
);
export const toolDedupeAbabStateKey = defineState<AbabOscillationState>(
  'toolDedupe.ababState',
  () => INITIAL_ABAB_STATE,
);

export class AgentToolDedupeService extends Service implements IAgentToolDedupeService {
  declare readonly _serviceBrand: undefined;
  private readonly stepDeferreds = new Map<string, Deferred<ToolDedupeResult>>();
  private readonly handoffVetoedCallIds = new Set<string>();
  private forceStoppedInStep = false;
  private ababRemindedInStep = false;
  private readonly repeatBreakerEnabled: boolean;

  constructor(
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IBootstrapService bootstrap: IBootstrapService,
    @IEventBus eventBus: IEventBus,
  ) {
    super();
    this.repeatBreakerEnabled = parseBooleanEnv(bootstrap.getEnv(REPEAT_BREAKER_ENV)) === true;
    this.states.contributeState(toolDedupeStepCallsKey);
    this.states.contributeState(toolDedupeOriginalCallIndexKey);
    this.states.contributeState(toolDedupeSyntheticCallIdsKey);
    this.states.contributeState(toolDedupeCallKeyByCallIdKey);
    this.states.contributeState(toolDedupeConsecutiveKeyKey);
    this.states.contributeState(toolDedupeConsecutiveCountKey);
    this.states.contributeState(toolDedupeActiveTurnIdKey);
    this.states.contributeState(toolDedupeActiveStepKey);
    this.states.contributeState(toolDedupeTurnCallRecordsKey);
    this.states.contributeState(toolDedupeTurnRepeatCountKey);
    this.states.contributeState(toolDedupeHandoffPhaseKey);
    this.states.contributeState(toolDedupeAbabStateKey);
    this._register(eventBus.subscribe(TurnEnded, () => this.clearTurnRecords()));
    loop.hooks.onWillBeginStep.register('toolDedupe', async (ctx, next) => {
      this.beginStep(ctx.turnId, ctx.step);
      await next();
    });
    loop.hooks.onDidFinishStep.register('toolDedupe', async (ctx, next) => {
      this.endStep();
      this.settleHandoff(ctx.turnId);
      await next();
    });
    toolExecutor.onBeforeExecuteTool((event) => {
      if (this.handoffPhase === 'active') {
        this.handoffVetoedCallIds.add(event.toolCall.id);
        event.veto(HANDOFF_VETO_RESULT);
        return;
      }
      const checked = this.checkToolCall(
        event.toolCall.id,
        event.toolCall.name,
        event.args,
        event.trace,
      );
      if (checked.syntheticResult !== null) {
        event.veto(checked.syntheticResult);
      }
    });
    toolExecutor.hooks.onDidExecuteTool.register('toolDedupe', async (ctx, next) => {
      if (this.handoffPhase === 'active') {
        this.handoffVetoedCallIds.add(ctx.toolCall.id);
        ctx.result = HANDOFF_VETO_RESULT;
        ctx.stopTurn = true;
        ctx.stopTurnReason = REPEAT_BREAKER_STOP_REASON;
        await next();
        return;
      }
      this.registerSkipped(
        ctx.toolCall.id,
        ctx.toolCall.name,
        ctx.args,
        ctx.toolCall.arguments,
        ctx.trace,
      );
      ctx.result = await this.finalizeResult(
        ctx.toolCall.id,
        ctx.toolCall.name,
        ctx.args,
        ctx.result,
        ctx.trace,
      );
      if (ctx.result.stopTurn === true) {
        ctx.stopTurn = true;
        if (ctx.result.stopTurnReason !== undefined) ctx.stopTurnReason = ctx.result.stopTurnReason;
      }
      await next();
    });
  }

  private get stepCalls(): string[] {
    return this.states.get(toolDedupeStepCallsKey);
  }

  private set stepCalls(value: string[]) {
    this.states.set(toolDedupeStepCallsKey, value);
  }

  private get originalCallIndex(): Map<string, number> {
    return this.states.get(toolDedupeOriginalCallIndexKey);
  }

  private get syntheticCallIds(): Set<string> {
    return this.states.get(toolDedupeSyntheticCallIdsKey);
  }

  private get callKeyByCallId(): Map<string, string> {
    return this.states.get(toolDedupeCallKeyByCallIdKey);
  }

  private get consecutiveKey(): string | null {
    return this.states.get(toolDedupeConsecutiveKeyKey);
  }

  private set consecutiveKey(value: string | null) {
    this.states.set(toolDedupeConsecutiveKeyKey, value);
  }

  private get consecutiveCount(): number {
    return this.states.get(toolDedupeConsecutiveCountKey);
  }

  private set consecutiveCount(value: number) {
    this.states.set(toolDedupeConsecutiveCountKey, value);
  }

  private get activeTurnId(): number | undefined {
    return this.states.get(toolDedupeActiveTurnIdKey);
  }

  private set activeTurnId(value: number | undefined) {
    this.states.set(toolDedupeActiveTurnIdKey, value);
  }

  private get activeStep(): number {
    return this.states.get(toolDedupeActiveStepKey);
  }

  private set activeStep(value: number) {
    this.states.set(toolDedupeActiveStepKey, value);
  }

  private get turnCallRecords(): Map<string, TurnCallRecord> {
    return this.states.get(toolDedupeTurnCallRecordsKey);
  }

  private get turnRepeatCount(): number {
    return this.states.get(toolDedupeTurnRepeatCountKey);
  }

  private set turnRepeatCount(value: number) {
    this.states.set(toolDedupeTurnRepeatCountKey, value);
  }

  private get handoffPhase(): HandoffPhase {
    return this.states.get(toolDedupeHandoffPhaseKey);
  }

  private set handoffPhase(value: HandoffPhase) {
    this.states.set(toolDedupeHandoffPhaseKey, value);
  }

  private get ababState(): AbabOscillationState {
    return this.states.get(toolDedupeAbabStateKey);
  }

  private set ababState(value: AbabOscillationState) {
    this.states.set(toolDedupeAbabStateKey, value);
  }

  private clearTurnRecords(): void {
    this.turnCallRecords.clear();
    this.turnRepeatCount = 0;
  }

  private beginStep(turnId?: number, step?: number): void {
    if (turnId !== undefined && turnId !== this.activeTurnId) {
      this.activeTurnId = turnId;
      this.consecutiveKey = null;
      this.consecutiveCount = 0;
      this.handoffPhase = 'idle';
      this.ababState = INITIAL_ABAB_STATE;
      this.clearTurnRecords();
    }
    if (step !== undefined) {
      this.activeStep = step;
    }
    this.forceStoppedInStep = false;
    this.ababRemindedInStep = false;
    this.handoffVetoedCallIds.clear();

    for (const deferred of this.stepDeferreds.values()) {
      deferred.resolve({
        output: 'Tool call deduplicated but original result was lost',
        isError: true,
      });
    }
    this.stepDeferreds.clear();
    this.stepCalls = [];
    this.originalCallIndex.clear();
    this.syntheticCallIds.clear();
    this.callKeyByCallId.clear();
  }

  private endStep(): void {
    for (const key of this.stepCalls) {
      if (key === this.consecutiveKey) {
        this.consecutiveCount += 1;
      } else {
        this.consecutiveKey = key;
        this.consecutiveCount = 1;
      }
    }
    this.ababState = evaluateAbabOscillation(
      this.ababState,
      stepBatchSignature(this.stepCalls),
    ).nextState;
  }

  private settleHandoff(turnId: number): void {
    const phase = this.handoffPhase;
    if (phase === 'active') {
      this.handoffPhase = 'done';
      const properties: ToolCallRepeatHandoffEvent = {
        turn_id: turnId,
        outcome: this.handoffVetoedCallIds.size > 0 ? 'vetoed' : 'text',
      };
      this.telemetry.track2('tool_call_repeat_handoff', properties);
      return;
    }
    if (phase !== 'idle' || !this.forceStoppedInStep) return;
    this.handoffPhase = 'pending';
    this.loop.notify({
      bypassMaxSteps: true,
      onConsume: () => {
        this.handoffPhase = 'active';
      },
      onDrop: () => {
        this.handoffPhase = 'done';
      },
    });
  }

  private recordTurnRepeat(
    toolCallId: string,
    toolName: string,
    args: unknown,
    key: string,
    trace: LLMRequestTrace | undefined,
  ): void {
    const signature = callSignature(key);
    const record = this.turnCallRecords.get(signature);
    if (record === undefined) {
      this.turnCallRecords.set(signature, { count: 0, lastStep: this.activeStep });
      return;
    }
    if (record.lastStep === this.activeStep) return;

    record.count += 1;
    record.lastStep = this.activeStep;
    this.turnRepeatCount += 1;
    const properties: ToolCallTurnRepeatEvent = {
      turn_id: this.activeTurnId,
      step_no: this.activeStep,
      tool_call_id: toolCallId,
      tool_name: toolName,
      turn_repeat_count: this.turnRepeatCount,
      args_hash: argsHash(args),
      trace_id: trace?.requestId,
    };
    this.telemetry.track2('tool_call_turn_repeat', properties);
  }

  private checkToolCall(
    toolCallId: string,
    toolName: string,
    args: unknown,
    trace: LLMRequestTrace | undefined,
  ): CheckedToolCall {
    const key = makeKey(toolName, args);
    const index = this.stepCalls.length;
    this.stepCalls.push(key);
    this.callKeyByCallId.set(toolCallId, key);

    const existing = this.stepDeferreds.get(key);
    if (existing !== undefined) {
      this.syntheticCallIds.add(toolCallId);
      this.recordDupType(toolCallId, toolName, args, 'same_step', trace);
      return { syntheticResult: DEDUPE_PLACEHOLDER_RESULT };
    }
    this.recordTurnRepeat(toolCallId, toolName, args, key, trace);
    this.stepDeferreds.set(key, makeDeferred<ToolDedupeResult>());
    this.originalCallIndex.set(toolCallId, index);
    if (this.consecutiveKey === key && this.consecutiveCount > 0) {
      this.recordDupType(toolCallId, toolName, args, 'cross_step', trace);
      return { syntheticResult: null };
    }
    return { syntheticResult: null };
  }

  private registerSkipped(
    toolCallId: string,
    toolName: string,
    args: unknown,
    rawArguments: unknown,
    trace: LLMRequestTrace | undefined,
  ): void {
    if (this.callKeyByCallId.has(toolCallId)) return;
    const keyArgs =
      rawArguments !== undefined &&
      rawArguments !== null &&
      parseToolCallArguments(rawArguments).parseFailed
        ? rawArguments
        : args;
    this.checkToolCall(toolCallId, toolName, keyArgs, trace);
  }

  private recordDupType(
    toolCallId: string,
    toolName: string,
    args: unknown,
    dupType: ToolCallDupType,
    trace: LLMRequestTrace | undefined,
  ): void {
    this.toolExecutor.recordDupType(toolCallId, dupType);
    const properties: ToolCallDedupDetectedEvent = {
      turn_id: this.activeTurnId,
      step_no: this.activeStep,
      tool_call_id: toolCallId,
      tool_name: toolName,
      dup_type: dupType,
      args_hash: argsHash(args),
      trace_id: trace?.requestId,
    };
    this.telemetry.track2('tool_call_dedup_detected', properties);
  }

  private async finalizeResult(
    toolCallId: string,
    toolName: string,
    args: unknown,
    result: ToolDedupeResult,
    trace: LLMRequestTrace | undefined,
  ): Promise<ToolDedupeResult> {
    const key = this.callKeyByCallId.get(toolCallId);
    if (key === undefined) return result;
    this.callKeyByCallId.delete(toolCallId);

    if (this.syntheticCallIds.delete(toolCallId)) {
      const deferred = this.stepDeferreds.get(key);
      if (deferred === undefined) return result;
      return deferred.promise;
    }
    const index = this.originalCallIndex.get(toolCallId);
    if (index === undefined) return result;
    this.originalCallIndex.delete(toolCallId);

    let lastKey = this.consecutiveKey;
    let streak = this.consecutiveCount;
    for (let i = 0; i <= index; i += 1) {
      const k = this.stepCalls[i]!;
      if (k === lastKey) {
        streak += 1;
      } else {
        lastKey = k;
        streak = 1;
      }
    }

    let finalResult = result;
    let action: 'none' | 'r1' | 'r2' | 'r3' | 'stop' = 'none';
    if (this.repeatBreakerEnabled) {
      if (streak >= REPEAT_FORCE_STOP_STREAK) {
        finalResult = forceStopResult(result, REMINDER_TEXT_3);
        action = 'stop';
        this.forceStoppedInStep = true;
      } else if (streak >= REPEAT_REMINDER_3_START) {
        finalResult = appendReminder(result, REMINDER_TEXT_3);
        action = 'r3';
      } else if (streak >= REPEAT_REMINDER_2_START) {
        finalResult = appendReminder(result, makeReminderText2(streak));
        action = 'r2';
      } else if (streak >= REPEAT_REMINDER_1_START) {
        finalResult = appendReminder(result, REMINDER_TEXT_1);
        action = 'r1';
      } else if (!this.ababRemindedInStep && index === this.stepCalls.length - 1) {
        const abab = evaluateAbabOscillation(this.ababState, stepBatchSignature(this.stepCalls));
        if (abab.cycleCount >= ABAB_FORCE_STOP_CYCLES) {
          finalResult = forceStopResult(finalResult, makeAbabReminderText2(abab.cycleCount));
          this.forceStoppedInStep = true;
          this.ababRemindedInStep = true;
        } else if (abab.cycleCount >= ABAB_REMINDER_2_START) {
          finalResult = appendReminder(finalResult, makeAbabReminderText2(abab.cycleCount));
          this.ababRemindedInStep = true;
        } else if (abab.cycleCount >= ABAB_REMINDER_1_START) {
          finalResult = appendReminder(finalResult, ABAB_REMINDER_TEXT_1);
          this.ababRemindedInStep = true;
        }
      }
    }

    if (streak >= 2) {
      const properties: ToolCallRepeatEvent = {
        turn_id: this.activeTurnId,
        tool_name: toolName,
        repeat_count: streak,
        action,
        trace_id: trace?.requestId,
      };
      this.telemetry.track2('tool_call_repeat', properties);
    }

    this.stepDeferreds.get(key)?.resolve(finalResult);
    return finalResult;
  }
}

export const __testing = {
  REMINDER_TEXT_1,
  REMINDER_TEXT_3,
  makeReminderText2,
  ABAB_REMINDER_TEXT_1,
  makeAbabReminderText2,
  REPEAT_REMINDER_1_START,
  REPEAT_REMINDER_2_START,
  REPEAT_REMINDER_3_START,
  REPEAT_FORCE_STOP_STREAK,
  REPEAT_BREAKER_STOP_REASON,
  HANDOFF_VETO_TEXT,
};

registerScopedService(
  LifecycleScope.Agent,
  IAgentToolDedupeService,
  AgentToolDedupeService,
  ScopeActivation.OnScopeCreated,
  'toolDedupe',
);
