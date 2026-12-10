import { createHash } from 'node:crypto';
import { z } from 'zod';

import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { isVisibleToClient, type VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IConfigService } from '#/app/config/config';
import { IProjectService } from '#/app/project/project';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { LifecycleScope } from '#/app/scopes';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { agentScopeOf, projectPersistenceScope, sessionScopeOf } from '#/project/sessionLifecycle/internal/addressing';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { Forked } from '#/session/agentLifecycle/forked';
import { AGENT_WIRE_RECORD_KEY, assertWireRecordsReaderVersion, isWireRecord, type WireRecord } from '#/wire/record';
import { CRON_SECTION, DEFAULT_CRON_CONFIG, type CronConfig } from './configSection';
import { isUnresolvedCronExecution, type CronExecution, type CronExecutionModel } from './cronExecution';
import { createCronExecutionState, foldCronExecution } from './cronExecutionFold';
import {
  CronHistoryIncompleteError, CronInvalidCursorError, ICronReadModel, type CronExecutionQuery, type CronExecutionRef,
  type CronReadPage, type CronTaskQuery, type CronTaskRef, type CronTaskView,
} from './cronReadModel';
import { cronStaleThresholdAt } from './cronTask';
import { resolveClockSources } from './internal/clock';
import { nextCronTaskFire } from './internal/jitter';

const keySchema = z.tuple([z.number(), z.string(), z.string()]);
const cursorSchema = z.tuple([z.string(), keySchema]);
type SortKey = z.infer<typeof keySchema>;

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareKeys(a: SortKey, b: SortKey): number {
  return b[0] - a[0] || compareText(a[1], b[1]) || compareText(a[2], b[2]);
}

function executionKey(run: CronExecution): SortKey {
  return [run.requestedAt, run.executionId, ''];
}

function paginate<T>(query: CronTaskQuery, scope: string, items: T[], key: (item: T) => SortKey, incompleteSessionIds: string[]): CronReadPage<T> {
  let after: SortKey | undefined;
  if (query.before !== undefined) {
    try {
      const [source, cursor] = cursorSchema.parse(JSON.parse(Buffer.from(query.before, 'base64url').toString()));
      if (source !== scope) throw new CronInvalidCursorError();
      after = cursor;
    } catch {
      throw new CronInvalidCursorError();
    }
  }
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)));
  const sorted = items.filter(item => !after || compareKeys(key(item), after) > 0)
    .toSorted((a, b) => compareKeys(key(a), key(b)));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = sorted.length > page.length && last !== undefined
    ? Buffer.from(JSON.stringify([scope, key(last)])).toString('base64url')
    : undefined;
  return { items: page, nextCursor, incompleteSessionIds };
}

class CronReadModelService extends Disposable implements ICronReadModel {
  declare readonly _serviceBrand: undefined;
  private readonly cache = new Map<string, { scope: string; digest: string; model: CronExecutionModel }>();

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IProjectService private readonly projects: IProjectService,
    @IProjectAliases private readonly aliases: IProjectAliases,
    @ISessionIndex private readonly index: ISessionIndex,
    @ISessionManager private readonly sessions: ISessionManager,
    @IAppendLogStore private readonly logs: IAppendLogStore,
    @IConfigService private readonly config: IConfigService,
  ) {
    super();
    this._register(this.logs.onDidWrite(write => {
      if (write.key !== AGENT_WIRE_RECORD_KEY) return;
      const sessionId = write.scope.split('/').at(-3);
      if (sessionId && this.cache.get(sessionId)?.scope === write.scope) this.cache.delete(sessionId);
    }));
    if (sessions.onWillDeleteSession) this._register(sessions.onWillDeleteSession(({ sessionId }) => this.cache.delete(sessionId)));
  }

  private async workspaceIds(workspaceId: string, visibility?: VisibilityClientKind): Promise<readonly string[]> {
    const projects = await this.projects.list();
    for (const project of projects) {
      if (!isVisibleToClient(project.visibility, visibility)) continue;
      const ids = await this.aliases.resolveAliasIds(project.id);
      if (ids.includes(workspaceId)) return ids;
    }
    return [];
  }

  private async member(ref: CronTaskRef, visibility?: VisibilityClientKind): Promise<SessionSummary | undefined> {
    const ids = await this.workspaceIds(ref.workspaceId, visibility);
    if (!ids.length) return undefined;
    const summary = await this.index.get(ref.sessionId);
    if (summary && ids.includes(summary.projectId) && isVisibleToClient(summary.visibility, visibility)) return summary;
    return undefined;
  }

  private async ledger(summary: SessionSummary): Promise<CronExecutionModel> {
    const project = projectPersistenceScope(this.bootstrap.scope('sessions'), summary.projectId);
    const scope = agentScopeOf(sessionScopeOf(project, summary.id), MAIN_AGENT_ID);
    try {
      const hash = createHash('sha256');
      const records: WireRecord[] = [];
      let first = true;
      for await (const record of this.logs.read<unknown>(scope, AGENT_WIRE_RECORD_KEY, {
        persistedOnly: true,
        onTruncate: () => { throw new CronHistoryIncompleteError(); },
      })) {
        if (!isWireRecord(record)) throw new CronHistoryIncompleteError();
        if (first) {
          assertWireRecordsReaderVersion([record]);
          first = false;
        }
        if (record.type === Forked.type) {
          const agentId = record['agentId'] === undefined ? MAIN_AGENT_ID : record['agentId'];
          if (agentId !== MAIN_AGENT_ID || !Forked.schema.safeParse({ ...record, agentId }).success) {
            throw new CronHistoryIncompleteError();
          }
        }
        if (record.type.startsWith('cron.') || record.type === Forked.type) {
          hash.update(JSON.stringify(record)).update('\n');
          records.push(record);
        }
      }
      const digest = hash.digest('hex');
      const cached = this.cache.get(summary.id);
      if (cached?.scope === scope && cached.digest === digest) return cached.model;
      const model = records.reduce(foldCronExecution, createCronExecutionState());
      this.cache.set(summary.id, { scope, digest, model });
      return model;
    } catch {
      this.cache.delete(summary.id);
      throw new CronHistoryIncompleteError();
    }
  }

  private async views(summary: SessionSummary, workspaceId: string): Promise<CronTaskView[]> {
    const model = await this.ledger(summary);
    const unresolved = new Set<string>();
    const latest = new Map<string, CronExecution>();
    for (const execution of model.executions.values()) {
      if (isUnresolvedCronExecution(execution)) unresolved.add(execution.taskId);
      const prior = latest.get(execution.taskId);
      if (!prior || compareKeys(executionKey(execution), executionKey(prior)) < 0) latest.set(execution.taskId, execution);
    }
    const agent = this.sessions.get(summary.id)?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    const config = this.config.get<CronConfig>(CRON_SECTION) ?? DEFAULT_CRON_CONFIG;
    const now = resolveClockSources(config.clock, config.debug).wallNow();
    const runCondition = config.disabled ? 'disabled' : !agent ? 'unloaded'
      : agent.accessor.get(IAgentLoopService).snapshot().state === 'running' ? 'busy' : 'idle';
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return Array.from(model.tasks, ([taskId, entry]) => {
      const latestExecution = latest.get(taskId);
      let nextFireAt: number | null = null;
      if (entry.planState === 'active') {
        try {
          nextFireAt = nextCronTaskFire(entry.task, now, config.noJitter);
        } catch {
          throw new CronHistoryIncompleteError();
        }
      }
      return {
        workspaceId,
        sessionId: summary.id,
        taskId,
        task: entry.task,
        planState: entry.planState,
        endedAt: entry.endedAt,
        latestExecution,
        sourceLoaded: agent !== undefined,
        hasUnresolvedExecution: unresolved.has(taskId),
        staleThresholdAt: entry.planState === 'active' ? cronStaleThresholdAt(entry.task, config.noStale) : null,
        runCondition,
        timeZone,
        nextFireAt,
        historyIncomplete: entry.historyIncomplete === true || entry.planState === 'legacy_ended',
      };
    });
  }

  async listTasks(query: CronTaskQuery, visibility?: VisibilityClientKind): Promise<CronReadPage<CronTaskView>> {
    const workspaceIds = await this.workspaceIds(query.workspaceId, visibility);
    const items: CronTaskView[] = [];
    const incomplete: string[] = [];
    let before: string | undefined;
    if (workspaceIds.length) {
      do {
        const page = await this.index.listRecent({ projectIds: workspaceIds, includeArchived: true, limit: 100, before, visibility });
        for (const summary of page.items) {
          try {
            items.push(...await this.views(summary, query.workspaceId));
          } catch {
            incomplete.push(summary.id);
          }
        }
        before = page.nextCursor;
      } while (before !== undefined);
    }
    return paginate(query, JSON.stringify(['tasks', query.workspaceId, visibility]), items,
      view => [view.task.createdAt, view.sessionId, view.taskId], incomplete);
  }

  async getTask(ref: CronTaskRef, visibility?: VisibilityClientKind): Promise<CronTaskView | undefined> {
    const summary = await this.member(ref, visibility);
    if (!summary) return undefined;
    return (await this.views(summary, ref.workspaceId)).find(view => view.taskId === ref.taskId);
  }

  async listExecutions(query: CronExecutionQuery, visibility?: VisibilityClientKind): Promise<CronReadPage<CronExecution>> {
    const summary = await this.member(query, visibility);
    const incomplete: string[] = [];
    let items: CronExecution[] = [];
    if (summary) {
      try {
        const model = await this.ledger(summary);
        items = [...model.executions.values()].filter(run => run.taskId === query.taskId);
      } catch {
        incomplete.push(summary.id);
      }
    }
    return paginate(query, JSON.stringify(['runs', query.workspaceId, query.sessionId, query.taskId, visibility]), items, executionKey, incomplete);
  }

  async getExecution(ref: CronExecutionRef, visibility?: VisibilityClientKind): Promise<CronExecution | undefined> {
    const summary = await this.member(ref, visibility);
    if (!summary) return undefined;
    const execution = (await this.ledger(summary)).executions.get(ref.executionId);
    return execution?.taskId === ref.taskId ? execution : undefined;
  }
}

registerScopedService(LifecycleScope.App, ICronReadModel, CronReadModelService, ScopeActivation.OnDemand, 'cronReadModel');
