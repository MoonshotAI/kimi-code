import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { VisibilityClientKind } from '#/app/clientKind/clientKind';
import type { Page } from '#/persistence/interface/queryStore';
import type { CronExecution, CronPlanState } from './cronExecution';
import type { CronTask } from './cronTask';

export interface CronTaskQuery {
  readonly workspaceId: string;
  readonly limit?: number;
  readonly before?: string;
}

export interface CronTaskRef {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly taskId: string;
}

export interface CronExecutionRef extends CronTaskRef {
  readonly executionId: string;
}

export interface CronExecutionQuery extends CronTaskRef, CronTaskQuery {}

export interface CronTaskView extends CronTaskRef {
  readonly task: CronTask;
  readonly planState: CronPlanState;
  readonly endedAt?: number;
  readonly nextFireAt: number | null;
  readonly timeZone: string;
  readonly runCondition: 'unloaded' | 'busy' | 'idle' | 'disabled';
  readonly latestExecution?: CronExecution;
  readonly sourceLoaded: boolean;
  readonly hasUnresolvedExecution: boolean;
  readonly staleThresholdAt: number | null;
  readonly historyIncomplete: boolean;
}

export interface CronReadPage<T> extends Page<T> {
  readonly incompleteSessionIds: readonly string[];
}

export class CronHistoryIncompleteError extends Error {
  constructor() {
    super('Session task history is incomplete');
  }
}

export class CronInvalidCursorError extends Error {
  constructor() {
    super('Invalid task history cursor');
  }
}

export interface ICronReadModel {
  readonly _serviceBrand: undefined;
  listTasks(query: CronTaskQuery, visibility?: VisibilityClientKind): Promise<CronReadPage<CronTaskView>>;
  getTask(ref: CronTaskRef, visibility?: VisibilityClientKind): Promise<CronTaskView | undefined>;
  listExecutions(query: CronExecutionQuery, visibility?: VisibilityClientKind): Promise<CronReadPage<CronExecution>>;
  getExecution(ref: CronExecutionRef, visibility?: VisibilityClientKind): Promise<CronExecution | undefined>;
}

export const ICronReadModel: ServiceIdentifier<ICronReadModel> = createDecorator<ICronReadModel>('cronReadModel');
