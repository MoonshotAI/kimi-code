import { createDecorator } from '#/_base/di/instantiation';
import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IWebSearchProviderService } from '#/app/auth/webSearch/webSearch';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { LifecycleScope } from '#/app/scopes';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionSubagentService } from '#/session/subagent/subagent';

import {
  executeWorkflow,
  WORKFLOW_CANCELLED_ERROR_MESSAGE,
  WORKFLOW_DEADLINE_ERROR_MESSAGE,
  type WorkflowRuntimeDeps,
} from './workflowRuntime';
import type { WorkflowMeta, WorkflowRunEntry, WorkflowRunResult } from './workflowTypes';

const CANCEL_SETTLE_GRACE_MS = 5_000;

const MAX_RETAINED_RUNS = 50;

export interface WorkflowStartInput {
  readonly script: string;
  readonly args?: unknown;
  readonly callerAgentId: string;
  readonly sessionContext: ISessionContext;
  readonly lifecycle: IAgentLifecycleService;
  readonly subagents: ISessionSubagentService;
  readonly deadlineMs?: number;
}

export interface IWorkflowService {
  readonly _serviceBrand: undefined;
  start(input: WorkflowStartInput): Promise<{ runId: string }>;
  status(runId: string): WorkflowRunResult | undefined;
  wait(runId: string, timeoutMs?: number): Promise<WorkflowRunResult>;
  cancel(runId: string): Promise<void>;
  listBuiltins(): readonly WorkflowMeta[];
}

export const IWorkflowService = createDecorator<IWorkflowService>('workflowService');

export class WorkflowService extends Disposable implements IWorkflowService {
  declare readonly _serviceBrand: undefined;

  private readonly runs = new Map<string, WorkflowRunEntry>();
  private counter = 0;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
    @IWebSearchProviderService private readonly webSearchProvider: IWebSearchProviderService,
  ) {
    super();
    this._register(
      toDisposable(() => {
        for (const entry of this.runs.values()) {
          if (entry.status === 'running') {
            entry.abortController.abort();
          }
        }
        this.runs.clear();
      }),
    );
  }

  async start(input: WorkflowStartInput): Promise<{ runId: string }> {
    const runId = `wf_${++this.counter}`;
    const entry: WorkflowRunEntry = {
      runId,
      status: 'running',
      agentCount: 0,
      startedAt: Date.now(),
      abortController: new AbortController(),
    };
    this.runs.set(runId, entry);
    this.pruneRuns();

    const runPromise = this.runWorkflow(runId, input, entry).catch((error) => {
      entry.status = 'failed';
      entry.error = error instanceof Error ? error.message : String(error);
      entry.finishedAt = Date.now();
      this.log.error('workflow.run.uncaught', { runId, error: entry.error });
    });
    entry.runPromise = runPromise;

    return { runId };
  }

  private pruneRuns(): void {
    if (this.runs.size <= MAX_RETAINED_RUNS) return;
    for (const [runId, entry] of this.runs) {
      if (this.runs.size <= MAX_RETAINED_RUNS) return;
      if (entry.status === 'running') continue;
      this.runs.delete(runId);
    }
  }

  private async runWorkflow(
    runId: string,
    input: WorkflowStartInput,
    entry: WorkflowRunEntry,
  ): Promise<void> {
    const deps: WorkflowRuntimeDeps = {
      lifecycle: input.lifecycle,
      subagents: input.subagents,
      sessionContext: input.sessionContext,
      log: this.log,
      callerAgentId: input.callerAgentId,
      workspaceRoot: input.sessionContext.cwd,
      webSearchProvider: this.webSearchProvider.getWebSearchProvider(),
    };

    try {
      const result = await executeWorkflow({
        script: input.script,
        args: input.args,
        deps,
        entry,
        ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
      });
      entry.status = 'completed';
      entry.result = result;
      entry.finishedAt = Date.now();
      this.log.info('workflow.run.completed', { runId, agentCount: entry.agentCount });
    } catch (error) {
      const reason = entry.abortController.signal.reason;
      const deadlineExceeded =
        reason instanceof Error && reason.message === WORKFLOW_DEADLINE_ERROR_MESSAGE;
      if (entry.abortController.signal.aborted && !deadlineExceeded) {
        entry.status = 'cancelled';
      } else {
        entry.status = 'failed';
        entry.error = error instanceof Error ? error.message : String(error);
      }
      entry.finishedAt = Date.now();
      this.log.warn('workflow.run.failed', { runId, error: entry.error });
    } finally {
      this.pruneRuns();
    }
  }

  status(runId: string): WorkflowRunResult | undefined {
    const entry = this.runs.get(runId);
    if (entry === undefined) return undefined;
    return toResult(entry);
  }

  async wait(runId: string, timeoutMs?: number): Promise<WorkflowRunResult> {
    const entry = this.runs.get(runId);
    if (entry === undefined) {
      return {
        runId,
        status: 'failed',
        error: 'Workflow run not found',
        agentCount: 0,
        startedAt: 0,
      };
    }

    if (entry.status !== 'running') {
      return toResult(entry);
    }

    const runPromise = entry.runPromise;
    if (runPromise !== undefined) {
      if (timeoutMs === undefined) {
        await runPromise;
        return toResult(entry);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const elapsed = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      try {
        await Promise.race([runPromise, elapsed]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    return toResult(entry);
  }

  async cancel(runId: string): Promise<void> {
    const entry = this.runs.get(runId);
    if (entry === undefined) return;
    if (entry.status !== 'running') return;

    entry.abortController.abort(new Error(WORKFLOW_CANCELLED_ERROR_MESSAGE));

    const runPromise = entry.runPromise;
    if (runPromise === undefined) return;

    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const gracePromise = new Promise<boolean>((resolve) => {
      graceTimer = setTimeout(() => {
        resolve(false);
      }, CANCEL_SETTLE_GRACE_MS);
    });

    try {
      const settled = await Promise.race([
        runPromise.then(
          () => true,
          () => true,
        ),
        gracePromise,
      ]);
      if (settled) return;
      this.log.warn('workflow.cancel.script-still-running', { runId });
    } finally {
      if (graceTimer) clearTimeout(graceTimer);
    }

    if (entry.status === 'running') {
      entry.status = 'cancelled';
      entry.finishedAt = Date.now();
      this.pruneRuns();
    }
  }

  listBuiltins(): readonly WorkflowMeta[] {
    return listBuiltinsLazy();
  }
}

function toResult(entry: WorkflowRunEntry): WorkflowRunResult {
  return {
    runId: entry.runId,
    status: entry.status,
    result: entry.result,
    error: entry.error,
    currentPhase: entry.currentPhase,
    agentCount: entry.agentCount,
    startedAt: entry.startedAt,
    finishedAt: entry.finishedAt,
  };
}

let listBuiltinsLazyFn: (() => readonly WorkflowMeta[]) | undefined;
function listBuiltinsLazy(): readonly WorkflowMeta[] {
  if (listBuiltinsLazyFn === undefined) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listBuiltins } = require('./workflowRegistry') as {
      listBuiltins: () => readonly WorkflowMeta[];
    };
    listBuiltinsLazyFn = listBuiltins;
  }
  return listBuiltinsLazyFn();
}

registerScopedService(
  LifecycleScope.App,
  IWorkflowService,
  WorkflowService,
  ScopeActivation.OnScopeCreated,
  'workflow',
);
