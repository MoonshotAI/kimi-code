import { z } from 'zod';

import { DisposableStore, type IDisposable } from '#/_base/di/lifecycle';
import type { AgentActorContext } from '#/agent/actorService/agentActorService';
import { ContextAppendLoopEvent } from '#/agent/contextMemory/contextEvents';
import { CoreLoopEvent, turnOutcomeReason } from '#/agent/loop/coreLoopEvent';
import { daemonFileRefFromPart } from '#/agent/media/mediaRef';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { PermissionRecordApprovalResult } from '#/agent/permissionRules/permissionRulesOps';
import { InteractionRequestEvent, InteractionResolvedEvent } from '#/features/interaction/interactionOps';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { TurnEnded } from '#/agent/loop/turnOps';
import { TaskStarted } from '#/agent/task/taskOps';
import { taskNotificationId } from '#/agent/task/taskOutput';
import { IAgentTaskService } from '#/agent/task/task';
import { PermissionApprovalRequested, PermissionApprovalResolved } from '#/agent/toolApproval/toolApprovalService';
import { IEventBus } from '#/app/event/eventBus';
import { IMarketCardService } from '#/app/marketCards/marketCardService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { WireRecord } from '#/wire/record';
import { cronFailureMessages, type CronExecution, type CronFailureKind, type CronResultRef } from './cronExecution';
import { CronExecutionFinished, CronExecutionObserved } from './cronExecutionOps';
import type { CronModelState } from './cronOps';

export type CronTurnOutcome = 'finished' | 'failed' | 'interrupted' | 'needs_review';

export function cronTurnOutcome(turn: {
  reason: TurnEnded['reason'] | undefined;
  continuation: TurnEnded['continuation'];
  modelStep: boolean;
  finalAnswer: boolean;
  background: boolean;
  approval: 'denied' | 'unverified' | undefined;
  incompleteResults: boolean;
  error: unknown;
}): { state: CronTurnOutcome; failureKind?: CronFailureKind } {
  if (turn.approval === 'unverified') return { state: 'needs_review' };
  if (turn.reason === 'failed') return { state: 'failed', failureKind: classifyCronFailure(turn.error) };
  if (turn.reason === 'cancelled') return { state: 'interrupted' };
  const completed = turn.continuation === 'none' || turn.continuation === undefined || turn.finalAnswer ||
    (turn.continuation === 'background' && turn.background);
  if (turn.reason !== 'completed' || !turn.modelStep || !completed) return { state: 'needs_review' };
  if (turn.approval === 'denied') return { state: 'failed', failureKind: 'permission' };
  return { state: turn.incompleteResults ? 'needs_review' : 'finished' };
}

export function classifyCronFailure(error: unknown): CronFailureKind {
  if (!error || typeof error !== 'object') return 'other';
  const details = 'details' in error && typeof error.details === 'object' && error.details !== null ? error.details : {};
  const codes = [
    'kind' in error && error.kind, 'code' in error && error.code, 'name' in error && error.name,
    'llmErrorKind' in details && details.llmErrorKind, 'providerErrorCode' in details && details.providerErrorCode,
  ];
  if (codes.some((value) => typeof value === 'string' && ['quota_exhausted', 'insufficient_quota', 'exceeded_current_quota_error', 'APIProviderQuotaExhaustedError'].includes(value))) return 'quota';
  if (codes.some((value) => typeof value === 'string' && ['rate_limit', 'provider.rate_limit', 'APIProviderRateLimitError'].includes(value))) return 'rate_limit';
  if (codes.some((value) => typeof value === 'string' && ['auth', 'provider.auth_error', 'permission_denied', 'fs.permission_denied', 'os.fs.permission_denied', 'storage.permission_denied', 'EACCES', 'EPERM'].includes(value))) return 'permission';
  return 'other';
}

const marketResult = z.object({
  schema_version: z.literal(1), kind: z.literal('market_card'), workspace_id: z.string(),
  card_id: z.uuid(), run_id: z.uuid(),
});

function marketExecutionRef(name: string | undefined, output: unknown, workspaceId: string): CronResultRef | undefined {
  if (name !== 'CreateMarketCard' && name !== 'RefreshMarketCard') return;
  const text = typeof output === 'string' ? output : z.tuple([z.object({ type: z.literal('text'), text: z.string() })]).safeParse(output).data?.[0].text;
  if (!text) return;
  try {
    const data = marketResult.safeParse(JSON.parse(text)).data;
    if (data?.workspace_id === workspaceId) return { kind: 'market', workspaceId, cardId: data.card_id, runId: data.run_id };
  } catch {
    return;
  }
}

async function outputFiles(output: string | readonly ContentPart[], store: ISessionMediaStore) {
  const refs: CronResultRef[] = [];
  let incomplete = false;
  if (typeof output === 'string') return { refs, incomplete };
  for (const part of output) {
    const media = daemonFileRefFromPart(part);
    if (!media) continue;
    try {
      if (await store.open(media.ref.fileId)) refs.push({ kind: 'file', artifactId: media.ref.fileId });
    } catch {
      incomplete = true;
    }
  }
  return { refs, incomplete };
}

const approvalIdentity = z.object({
  id: z.string(), turnId: z.number(), toolCallId: z.string(), toolName: z.string(), sessionId: z.string(), agentId: z.string(),
});
const approvalDecision = z.object({ decision: z.enum(['approved', 'rejected', 'cancelled']) });

function journalApprovals(records: readonly WireRecord[], turnId: number, calls: Map<string, { name: string }>, sessionId: string) {
  const requests = records.filter((record) => record.type === InteractionRequestEvent.type && record['kind'] === 'approval');
  const responses = records.filter((record) => record.type === InteractionResolvedEvent.type);
  const decisions = records.filter((record) => record.type === PermissionRecordApprovalResult.type && record['turnId'] === turnId);
  let denied = false;
  const verified = new Set<string>();
  let incomplete = false;
  for (const request of requests) {
    const identity = approvalIdentity.safeParse(request['request']).data;
    if (identity?.turnId !== turnId) continue;
    if (requests.filter((item) => item['id'] === identity.id).length !== 1 || identity.sessionId !== sessionId ||
      request['agentId'] !== identity.agentId || request['id'] !== identity.id ||
      request['toolCallId'] !== identity.toolCallId || calls.get(identity.toolCallId)?.name !== identity.toolName) {
      incomplete = true;
      continue;
    }
    const matched = responses.filter((response) => response['id'] === identity.id);
    const results = decisions.filter((decision) => decision['toolCallId'] === identity.toolCallId && decision['toolName'] === identity.toolName);
    const answer = approvalDecision.safeParse(matched[0]?.['response']).data?.decision;
    if (matched.length !== 1 || results.length !== 1 || !answer || approvalDecision.safeParse(results[0]?.['result']).data?.decision !== answer) {
      incomplete = true;
    } else {
      verified.add(identity.toolCallId);
      if (answer !== 'approved') denied = true;
    }
  }
  if (decisions.some((decision) => requests.filter((request) => {
    const identity = approvalIdentity.safeParse(request['request']).data;
    return identity?.turnId === turnId && identity.toolCallId === decision['toolCallId'];
  }).length !== 1)) incomplete = true;
  const decision = incomplete ? 'unverified' : denied ? 'denied' : undefined;
  return { decision, verified } as const;
}

export async function journalToolEvidence(records: readonly WireRecord[], turnId: number, runtime: AgentActorContext<CronModelState>) {
  const calls = new Map<string, { uuid?: string; name: string }>();
  const resultRefs: CronResultRef[] = [];
  let incomplete = false;
  for (const record of records) {
    if (record.type === TaskStarted.type) {
      const task = TaskStarted.schema.safeParse(record).data?.info;
      const callId = task?.kind === 'question' ? task.toolCallId : task?.parentToolCallId;
      if (callId && task && task.detached !== false && calls.has(callId)) resultRefs.push({ kind: 'background', taskId: task.taskId });
    }
    if (record.type !== ContextAppendLoopEvent.type) continue;
    const event = ContextAppendLoopEvent.schema.safeParse(record).data?.event;
    if (event?.type === 'tool.call' && event.turnId === String(turnId)) {
      calls.set(event.toolCallId, { uuid: event.uuid, name: event.name });
    }
    if (event?.type !== 'tool.result' || !event.result || event.result.isError) continue;
    const call = calls.get(event.toolCallId);
    if (!call?.uuid || call.uuid !== event.parentUuid) continue;
    const files = await outputFiles(event.result.output, runtime.get(ISessionMediaStore));
    resultRefs.push(...files.refs);
    incomplete ||= files.incomplete;
    if (call.name !== 'CreateMarketCard' && call.name !== 'RefreshMarketCard') continue;
    const ref = marketExecutionRef(call.name, event.result.output, runtime.get(ISessionContext).workspaceId);
    if (ref) resultRefs.push(ref);
    else incomplete = true;
  }
  const approval = journalApprovals(records, turnId, calls, runtime.get(ISessionContext).sessionId);
  return { toolCallIds: [...calls.keys()], resultRefs, incompleteResults: incomplete, approval };
}

type Observation = Omit<ConstructorParameters<typeof CronExecutionObserved>[0], 'executionId'>;
type Terminal = Omit<ConstructorParameters<typeof CronExecutionFinished>[0], 'executionId' | 'finishedAt'>;

export class CronExecutionObserver {
  private disposed = false;
  private readonly subscriptions = new Map<string, DisposableStore>();
  private readonly handledNotices = new Map<string, Set<string>>();
  private readonly continuing = new Set<string>();
  private readonly outcomes = new Map<string, () => Terminal>();

  constructor(private readonly runtime: AgentActorContext<CronModelState>, private readonly now: () => number) {}

  observe(execution: CronExecution): IDisposable {
    const runtime = this.runtime;
    const bus = runtime.get(IEventBus);
    const session = runtime.get(ISessionContext);
    const { executionId } = execution;
    const store = new DisposableStore();
    this.subscriptions.set(executionId, store);
    let turnId: number | undefined;
    let activePromptId = execution.promptId;
    const consumed = new Set<string>();
    let continuationTurn: number | undefined;
    const backgrounds = new Set(execution.resultRefs.flatMap((ref) => ref.kind === 'background' ? [ref.taskId] : []));
    let modelStep = false;
    let finalAnswer = false;
    let incomplete = false;
    let denial: 'permission' | undefined;
    const calls = new Map<string, string>();
    const approvals = new Map<string, string>();
    const record = (data: Observation) => runtime.send({ type: 'cron.tick', command: () =>
      runtime.dispatch(new CronExecutionObserved({ executionId, ...data })) });
    const matches = (event: PermissionApprovalRequested) => event.sessionId === session.sessionId && event.agentId === runtime.agent.agentId &&
      event.turnId === turnId && calls.get(event.toolCallId) === event.toolName;
    store.add(bus.subscribe(PermissionApprovalRequested, (event) => {
      if (!event.id || !matches(event)) return;
      approvals.set(event.id, event.toolCallId);
      record({ state: 'waiting_approval', turnIds: [String(event.turnId)], toolCallIds: [event.toolCallId] });
    }));
    store.add(bus.subscribe(PermissionApprovalResolved, (event) => {
      if (!event.id || !matches(event) || approvals.get(event.id) !== event.toolCallId) return;
      approvals.delete(event.id);
      if (event.decision === 'rejected' || event.decision === 'cancelled') denial = 'permission';
      record({ state: approvals.size ? 'waiting_approval' : 'running', ...(denial && { failureKind: denial }) });
    }));
    store.add(bus.subscribe(CoreLoopEvent, (envelope) => {
      if (envelope.agentId !== runtime.agent.agentId) return;
      const event = envelope.event;
      const message = event.type === 'turn.started' || event.type === 'message.appended' ? event.message : undefined;
      const attributes = message?.role === 'user' ? message.attributes : undefined;
      const origin = attributes?.origin;
      const taskNotice = origin?.kind === 'task' && 'taskId' in origin && 'status' in origin && typeof origin.taskId === 'string' && typeof origin.status === 'string' &&
        backgrounds.has(origin.taskId) && 'notificationId' in origin && origin.notificationId === attributes?.promptId && attributes?.promptId === taskNotificationId(origin.taskId, origin.status);
      if (event.type === 'turn.started' && taskNotice && attributes?.promptId) {
        continuationTurn = event.turnId;
        this.continuing.add(executionId);
        activePromptId = attributes.promptId;
        modelStep = false;
        finalAnswer = false;
        calls.clear();
        approvals.clear();
        denial = undefined;
      }
      if (event.type === 'turn.started' && !event.promptOnly && attributes?.promptId === activePromptId) turnId = event.turnId;
      if (event.type === 'message.appended' && attributes?.promptId === activePromptId) {
        record({ state: 'running', turnIds: [String(event.turnId)] });
      }
      if (event.type === 'message.appended' && taskNotice && event.turnId !== continuationTurn && event.turnId !== turnId) {
        runtime.send({ type: 'cron.tick', command: () => this.finish(executionId, { state: 'needs_review' }) });
        return;
      }
      if (event.type === 'turn.ended' && event.turnId === continuationTurn && event.turnId !== turnId) {
        runtime.send({ type: 'cron.tick', command: () => this.finish(executionId, { state: 'needs_review' }) });
        return;
      }
      if (!('turnId' in event) || turnId === undefined || event.turnId !== turnId) return;
      if (event.type === 'message.appended' && event.message.role === 'user' && event.source !== 'remind' && attributes?.promptId !== activePromptId && !taskNotice) turnId = undefined;
      if (event.type === 'message.appended' && taskNotice && attributes?.promptId) consumed.add(attributes.promptId);
      if (event.type === 'llm.requested') {
        modelStep = true;
        finalAnswer = false;
      }
      if (event.type === 'message.appended' && event.message.role === 'assistant') {
        for (const call of event.message.toolCalls) calls.set(call.id, call.name);
        finalAnswer = event.source === 'llm' && event.message.attributes?.finish?.finishReason === 'completed' && !event.message.toolCalls.length && event.message.content.some((part) => part.type === 'text' && part.text.length > 0);
      }
      if (event.type === 'tool.started') {
        calls.set(event.toolCall.id, event.toolCall.name);
        record({ state: approvals.size ? 'waiting_approval' : 'running', toolCallIds: [event.toolCall.id] });
      }
      if (event.type === 'tool.ended' && calls.has(event.toolCallId)) {
        const refs: CronResultRef[] = [];
        if (event.detached && event.taskId) {
          backgrounds.add(event.taskId);
          refs.push({ kind: 'background', taskId: event.taskId });
        }
        if (!event.result?.isError && !event.outcome.message.attributes?.isError) {
          const output = event.result?.output ?? event.outcome.message.content;
          if (typeof output !== 'string' && output.some((part) => part.type === 'image_url' || part.type === 'video_url')) {
            const state = approvals.size ? 'waiting_approval' : 'running';
            runtime.send({ type: 'cron.tick', command: async () => {
              const files = await outputFiles(output, runtime.get(ISessionMediaStore));
              incomplete ||= files.incomplete;
              if (files.refs.length) await runtime.dispatch(new CronExecutionObserved({ executionId, state, resultRefs: files.refs }));
            } });
          }
          const name = calls.get(event.toolCallId);
          if (name === 'CreateMarketCard' || name === 'RefreshMarketCard') {
            const ref = marketExecutionRef(name, event.result?.output ?? event.outcome.message.content, session.workspaceId);
            if (ref) refs.push(ref);
            else incomplete = true;
          }
        }
        if (refs.length) record({ state: approvals.size ? 'waiting_approval' : 'running', resultRefs: refs });
      }
      if (event.type === 'turn.ended') {
        this.markNoticesHandled(executionId, consumed);
        consumed.clear();
        const turn = {
          reason: turnOutcomeReason(event.outcome), continuation: event.continuation, modelStep, finalAnswer,
          background: backgrounds.size > 0, error: event.outcome.type === 'failed' ? event.outcome.error : undefined,
          approval: denial ? 'denied' : undefined,
        } as const;
        if (finalAnswer) record({ state: 'running', resultRefs: [{ kind: 'session', turnId: String(event.turnId) }] });
        const outcome = () => cronTurnOutcome({ ...turn, incompleteResults: incomplete });
        if (event.turnId === continuationTurn) {
          runtime.send({ type: 'cron.tick', command: () => {
            this.continuing.delete(executionId);
            return this.settle(executionId, outcome());
          } });
        } else {
          this.outcomes.set(executionId, outcome);
        }
        turnId = undefined;
      }
    }));
    return { dispose: () => this.release(executionId) };
  }

  markNoticesHandled(id: string, notices: Iterable<string>): void {
    const handled = this.handledNotices.get(id) ?? new Set<string>();
    for (const notice of notices) handled.add(notice);
    this.handledNotices.set(id, handled);
  }

  private release(id: string): void {
    this.handledNotices.delete(id);
    this.subscriptions.get(id)?.dispose();
    this.subscriptions.delete(id);
    this.outcomes.delete(id);
    this.continuing.delete(id);
  }

  async settle(executionId: string, recovered?: Terminal): Promise<void> {
    let outcome = recovered ?? this.outcomes.get(executionId)?.() ?? { state: 'needs_review' };
    const execution = this.runtime.getState().ledger.executions.get(executionId);
    if (this.disposed || !execution || execution.finishedAt !== undefined) return;
    if (outcome.state === 'finished' && execution.failureKind === 'permission') outcome = { state: 'failed', failureKind: 'permission' };
    if (outcome.state === 'finished' && execution.resultRefs.some((ref) => ref.kind === 'market' || ref.kind === 'background')) {
      if (!this.subscriptions.has(executionId)) this.observe(execution);
      if (this.continuing.has(executionId)) return;
      await this.runtime.dispatch(new CronExecutionObserved({ executionId, state: 'waiting_result' }));
      await this.checkResults(execution);
    } else {
      await this.finish(executionId, outcome);
    }
  }

  async checkResults(execution: CronExecution): Promise<void> {
    let terminal: Terminal = { state: 'finished' };
    let pending = false;
    const refs = execution.resultRefs.filter((ref) => ref.kind === 'market' || ref.kind === 'background');
    for (const ref of refs) {
      if (ref.kind === 'background') {
        const task = this.runtime.get(IAgentTaskService).getTask(ref.taskId);
        if (!task || task.status === 'lost') terminal = { state: 'needs_review' };
        else if (task.status === 'running') pending = true;
        else if (task.detached !== false && !task.terminalNotificationSuppressed && !this.handledNotices.get(execution.executionId)?.has(taskNotificationId(task.taskId, task.status))) pending = true;
        else if (task.status === 'killed') terminal = { state: 'interrupted' };
        else if (task.status !== 'completed') terminal = { state: 'failed', failureKind: 'other' };
      } else {
        if (ref.workspaceId !== this.runtime.get(ISessionContext).workspaceId) {
          terminal = { state: 'needs_review' };
          continue;
        }
        try {
          const run = await this.runtime.get(IMarketCardService).getRun(ref.workspaceId, ref.cardId, ref.runId);
          if (run.runId !== ref.runId) terminal = { state: 'needs_review' };
          else if (run.state === 'running') pending = true;
          else if (run.state === 'interrupted') terminal = { state: 'interrupted' };
          else if (run.state !== 'success') terminal = { state: 'failed', failureKind: 'other', ...(run.state === 'empty' && { error: 'EMPTY_DATA' }) };
        } catch {
          terminal = { state: 'needs_review' };
        }
      }
    }
    if (!pending && !this.continuing.has(execution.executionId)) await this.finish(execution.executionId, refs.length ? terminal : { state: 'needs_review' });
  }

  private async finish(executionId: string, outcome: Terminal): Promise<void> {
    this.release(executionId);
    if (this.disposed || this.runtime.getState().ledger.executions.get(executionId)?.finishedAt !== undefined) return;
    const error = outcome.error ?? (outcome.failureKind ? cronFailureMessages[outcome.failureKind] : undefined);
    await this.runtime.dispatch(new CronExecutionFinished({ executionId, ...outcome, error, finishedAt: this.now() }));
    await this.runtime.get(IEventDispatcher).flush();
    if (!this.disposed) this.runtime.send({ type: 'cron.tick' });
  }

  dispose(): void {
    this.disposed = true;
    for (const id of this.subscriptions.keys()) this.release(id);
  }
}
