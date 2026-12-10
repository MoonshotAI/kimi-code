import { current, enableMapSet, isDraft, produce } from 'immer';

import type { WireRecord } from '#/wire/record';
import { Forked } from '#/session/agentLifecycle/forked';
import type { CronExecutionModel } from './cronExecution';
import { CronExecutionFinished, CronExecutionHandingOff, CronExecutionObserved, CronExecutionQueued } from './cronExecutionOps';
import { CronAdd, CronCursor, CronDelete } from './cronOps';

enableMapSet();

export function createCronExecutionState(): CronExecutionModel {
  return { tasks: new Map(), executions: new Map(), idempotencyKeys: new Map() };
}

export function foldCronExecution(state: CronExecutionModel, record: WireRecord): CronExecutionModel {
  if (record.type === Forked.type) return createCronExecutionState();
  return produce(isDraft(state) ? current(state) : state, (model) => {
    switch (record.type) {
      case CronAdd.type: {
        const { task } = CronAdd.schema.parse(record);
        model.tasks.set(task.id, { task, planState: 'active', ...(task.lastFiredAt === undefined ? {} : { historyIncomplete: true }) });
        break;
      }
      case CronCursor.type: {
        const { id, lastFiredAt } = CronCursor.schema.parse(record);
        const retained = model.tasks.get(id);
        if (retained?.planState === 'active') {
          retained.task.lastFiredAt = lastFiredAt;
          if (retained.lastRecordedOccurrence !== lastFiredAt) retained.historyIncomplete = true;
          delete retained.lastRecordedOccurrence;
        }
        break;
      }
      case CronDelete.type: {
        const { ids, reason, endedAt } = CronDelete.schema.parse(record);
        for (const id of ids) {
          const retained = model.tasks.get(id);
          if (retained?.planState !== 'active') continue;
          retained.planState = reason ?? 'legacy_ended';
          if ((reason === 'expired' || reason === 'one_shot_fired') && retained.lastRecordedOccurrence === undefined) retained.historyIncomplete = true;
          if (endedAt !== undefined) retained.endedAt = endedAt;
          if (reason !== 'cancelled') continue;
          for (const execution of model.executions.values()) {
            if (execution.taskId === id && execution.state === 'queued' && execution.trigger === 'scheduled') {
              execution.state = 'cancelled';
              if (endedAt !== undefined) execution.finishedAt = endedAt;
            }
          }
        }
        break;
      }
      case CronExecutionQueued.type: {
        const intent = CronExecutionQueued.schema.parse(record);
        const key = JSON.stringify([intent.taskId, intent.trigger, intent.idempotencyKey]);
        if (model.idempotencyKeys.has(key) || model.executions.has(intent.executionId)) break;
        const retained = model.tasks.get(intent.taskId);
        if (intent.trigger === 'scheduled' && retained) retained.lastRecordedOccurrence = intent.occurrenceEnd;
        model.idempotencyKeys.set(key, intent.executionId);
        model.executions.set(intent.executionId, { ...intent, state: 'queued', turnIds: [], toolCallIds: [], resultRefs: [] });
        break;
      }
      case CronExecutionHandingOff.type: {
        const { executionId, handedOffAt } = CronExecutionHandingOff.schema.parse(record);
        const execution = model.executions.get(executionId);
        if (execution?.state !== 'queued') break;
        execution.state = 'handing_off';
        execution.handedOffAt = handedOffAt;
        break;
      }
      case CronExecutionObserved.type: {
        const observation = CronExecutionObserved.schema.parse(record);
        const execution = model.executions.get(observation.executionId);
        if (!execution || execution.finishedAt !== undefined || execution.state === 'cancelled') break;
        execution.state = observation.state;
        execution.startedAt ??= observation.startedAt;
        if (observation.failureKind) execution.failureKind = observation.failureKind;
        execution.turnIds = [...new Set([...execution.turnIds, ...observation.turnIds ?? []])];
        execution.toolCallIds = [...new Set([...execution.toolCallIds, ...observation.toolCallIds ?? []])];
        for (const ref of observation.resultRefs ?? []) {
          if (!execution.resultRefs.some((existing) => JSON.stringify(existing) === JSON.stringify(ref))) execution.resultRefs.push(ref);
        }
        break;
      }
      case CronExecutionFinished.type: {
        const result = CronExecutionFinished.schema.parse(record);
        const execution = model.executions.get(result.executionId);
        if (execution && execution.finishedAt === undefined && execution.state !== 'cancelled') Object.assign(execution, result);
        break;
      }
    }
  });
}
