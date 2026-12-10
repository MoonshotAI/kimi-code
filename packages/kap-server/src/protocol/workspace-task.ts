import { CronHistoryIncompleteError, cronFailureMessages, type CronExecution, type CronResultRef, type CronTask, type CronTaskView } from '@moonshot-ai/agent-core-v2';

function turnNumber(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0 || String(number) !== value) throw new CronHistoryIncompleteError();
  return number;
}

function toWireTaskResult(ref: CronResultRef) {
  switch (ref.kind) {
    case 'session': return { kind: ref.kind, turn_number: turnNumber(ref.turnId) };
    case 'file': return { kind: ref.kind, artifact_id: ref.artifactId };
    case 'background': return { kind: ref.kind, task_id: ref.taskId };
    case 'market': return { kind: ref.kind, workspace_id: ref.workspaceId, card_id: ref.cardId, run_id: ref.runId };
  }
}

export function toWireWorkspaceTaskRun(value: CronExecution) {
  return {
    execution_id: value.executionId,
    task_id: value.taskId,
    ...(value.trigger === 'manual' ? { trigger: value.trigger } : {
      trigger: value.trigger,
      scheduled_at: value.scheduledAt,
      occurrence_end: value.occurrenceEnd,
      coalesced_count: value.coalescedCount,
    }),
    idempotency_key: value.idempotencyKey,
    prompt_id: value.promptId,
    requested_at: value.requestedAt,
    handed_off_at: value.handedOffAt,
    started_at: value.startedAt,
    finished_at: value.finishedAt,
    failure_kind: value.failureKind,
    error: value.error && (value.error === 'EMPTY_DATA' ? value.error : cronFailureMessages[value.failureKind ?? 'other']),
    state: value.state,
    turn_numbers: value.turnIds.map(turnNumber),
    tool_call_ids: value.toolCallIds,
    result_refs: value.resultRefs.map(toWireTaskResult),
  };
}

function toWireWorkspaceTaskSnapshot(value: CronTask) {
  return {
    id: value.id,
    cron: value.cron,
    prompt: value.prompt,
    created_at: value.createdAt,
    recurring: value.recurring,
    last_fired_at: value.lastFiredAt,
    tags: value.tags,
  };
}

export function toWireWorkspaceTask(value: CronTaskView) {
  return {
    workspace_id: value.workspaceId,
    session_id: value.sessionId,
    task_id: value.taskId,
    task: toWireWorkspaceTaskSnapshot(value.task),
    plan_state: value.planState,
    ended_at: value.endedAt,
    next_fire_at: value.nextFireAt,
    time_zone: value.timeZone,
    run_condition: value.runCondition,
    latest_execution: value.latestExecution && toWireWorkspaceTaskRun(value.latestExecution),
    source_loaded: value.sourceLoaded,
    has_unresolved_execution: value.hasUnresolvedExecution,
    stale_threshold_at: value.staleThresholdAt,
    history_incomplete: value.historyIncomplete,
  };
}
