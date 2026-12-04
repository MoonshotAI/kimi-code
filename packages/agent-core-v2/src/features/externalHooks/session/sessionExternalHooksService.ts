import { toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IModelService } from '#/llm-adapter/model/model';
import { IHostTimers, type IHostTimerHandle } from '#/os/interface/hostTimers';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import {
  type AgentTaskStartHookContext,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
} from '#/session/subagent/subagent';
import {
  type SessionCloseReason,
  type SessionCreateSource,
} from '#/project/sessionLifecycle/sessionLifecycle';

import { IExternalHooksRunnerService } from '../app/externalHooksRunner';
import { collectAdditionalContext } from '../internal/matchHooks';
import { sessionStartHookEntry } from '../internal/sessionStart';
import type { ISessionExternalHooksService } from './sessionExternalHooks';

type SessionStartHookSource = Exclude<SessionCreateSource, 'fork' | 'reclaimed'>;
type SessionEndHookReason = Exclude<SessionCloseReason, 'reclaim'>;

const HEARTBEAT_INTERVAL_MS = 60_000;

export class SessionExternalHooksService extends Service implements ISessionExternalHooksService {
  declare readonly _serviceBrand: undefined;

  private sessionTitle: string | undefined;
  private readonly createdAt = Date.now();

  constructor(
    @ISessionContext private readonly context: ISessionContext,
    @ISessionManager lifecycle: ISessionManager,
    @ISessionSubagentService subagents: ISessionSubagentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionAgentProfileCatalog private readonly profiles: ISessionAgentProfileCatalog,
    @IModelService private readonly models: IModelService,
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @IExternalHooksRunnerService private readonly runner: IExternalHooksRunnerService,
    @IHostTimers private readonly timers: IHostTimers,
  ) {
    super();
    void this.metadata
      .read()
      .then((meta) => {
        this.sessionTitle = meta.title;
      })
      .catch(() => undefined);
    this._register(
      this.metadata.onDidChangeMetadata((event) => {
        if (!event.changed.includes('title')) return;
        void this.metadata
          .read()
          .then((meta) => {
            this.sessionTitle = meta.title;
          })
          .catch(() => undefined);
      }),
    );
    const onDidCreate = lifecycle.onDidCreateSession;
    if (onDidCreate !== undefined) {
      this._register(
        onDidCreate((event) => {
          if (event.sessionId !== this.context.sessionId) return;
          if (event.source === 'fork' || event.source === 'reclaimed') {
            this.settleSessionStart();
            return;
          }
          event.waitUntil(
            this.triggerSessionStart(event.source).finally(() => {
              this.settleSessionStart();
            }),
          );
        }),
      );
    }
    const onWillClose = lifecycle.onWillCloseSession;
    if (onWillClose !== undefined) {
      this._register(
        onWillClose((event) => {
          if (event.sessionId !== this.context.sessionId || event.reason === 'reclaim') return;
          event.waitUntil(this.triggerSessionEnd(event.reason));
        }),
      );
    }
    this._register(
      subagents.hooks.onWillStartAgentTask.register('externalHooks', async (ctx, next) => {
        await this.runSubagentStart(ctx);
        await next();
      }),
    );
    this._register(subagents.onDidStopAgentTask((ctx) => this.notifySubagentStop(ctx)));
    this._register({
      dispose: () => {
        this.settleSessionStart();
      },
    });

    void this.runner.ready.then(() => this.syncHeartbeat()).catch(() => undefined);
    this._register(this.runner.onDidReload(() => this.syncHeartbeat()));
    this._register(toDisposable(() => this.disarmHeartbeat()));
  }

  private heartbeat: IHostTimerHandle | undefined;

  private syncHeartbeat(): void {
    try {
      if (this.runner.hasHooksFor('SessionHeartbeat')) {
        this.armHeartbeat();
      } else {
        this.disarmHeartbeat();
      }
    } catch {}
  }

  private armHeartbeat(): void {
    this.disarmHeartbeat();
    this.heartbeat = this.timers.setTimeout(() => {
      this.heartbeat = undefined;
      this.tickHeartbeat();
      if (this.runner.hasHooksFor('SessionHeartbeat')) this.armHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private disarmHeartbeat(): void {
    if (this.heartbeat === undefined) return;
    this.timers.clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
  }

  private async hookCwd(): Promise<string> {
    await this.metadata.ready;
    return this.metadata.effectiveCwd;
  }

  private pendingSessionStartContext: string | undefined;
  private sessionStartSettled = false;
  private readonly sessionStartWaiters: Array<() => void> = [];

  takeSessionStartContext(): string | undefined {
    const context = this.pendingSessionStartContext;
    this.pendingSessionStartContext = undefined;
    return context;
  }

  async whenSessionStartSettled(): Promise<void> {
    await this.runner.settled();
    if (!this.runner.hasHooksFor('SessionStart')) return;
    if (this.sessionStartSettled) return;
    await new Promise<void>((resolve) => {
      this.sessionStartWaiters.push(resolve);
    });
  }

  private settleSessionStart(): void {
    if (this.sessionStartSettled) return;
    this.sessionStartSettled = true;
    for (const resolve of this.sessionStartWaiters.splice(0)) resolve();
  }

  private async triggerSessionStart(source: SessionStartHookSource): Promise<void> {
    const results = await this.runner.trigger('SessionStart', {
      matcherValue: source,
      cwd: await this.hookCwd(),
      sessionId: this.context.sessionId,
      inputData: {
        source,
        sessionTitle: this.sessionTitle,
        model: this.models.getDefaultModel(),
        profile: await this.defaultProfileName(),
      },
    });
    const additionalContext = collectAdditionalContext(results);
    if (additionalContext === undefined) return;
    this.pendingSessionStartContext = additionalContext;
    this.deliverSessionStartContext();
  }

  private deliverSessionStartContext(): void {
    const handle = this.agents.handleOf(MAIN_AGENT_ID);
    if (handle === undefined) return;
    const additionalContext = this.takeSessionStartContext();
    if (additionalContext === undefined) return;
    try {
      handle.accessor.get(IAgentLoopService).remind(sessionStartHookEntry(additionalContext));
    } catch {}
  }

  private async defaultProfileName(): Promise<string | undefined> {
    try {
      await this.profiles.ready;
      return this.profiles.getDefault().name;
    } catch {
      return undefined;
    }
  }

  private async triggerSessionEnd(reason: SessionEndHookReason): Promise<void> {
    await this.runner.trigger('SessionEnd', {
      matcherValue: reason,
      cwd: await this.hookCwd(),
      sessionId: this.context.sessionId,
      inputData: { reason, sessionTitle: this.sessionTitle },
    });
  }

  private tickHeartbeat(): void {
    try {
      if (!this.runner.hasHooksFor('SessionHeartbeat')) return;
      void this.hookCwd()
        .then((cwd) =>
          this.runner.fireAndForgetTrigger('SessionHeartbeat', {
            cwd,
            sessionId: this.context.sessionId,
            inputData: {
              sessionTitle: this.sessionTitle,
              uptimeMs: Date.now() - this.createdAt,
            },
          }),
        )
        .catch(() => undefined);
    } catch {}
  }

  private async runSubagentStart(ctx: AgentTaskStartHookContext): Promise<void> {
    ctx.signal.throwIfAborted();
    await this.runner.trigger('SubagentStart', {
      matcherValue: ctx.agentName,
      signal: ctx.signal,
      cwd: await this.hookCwd(),
      sessionId: this.context.sessionId,
      inputData: {
        agentName: ctx.agentName,
        prompt: ctx.prompt,
        sessionTitle: this.sessionTitle,
      },
    });
    ctx.signal.throwIfAborted();
  }

  private notifySubagentStop(ctx: AgentTaskStopHookContext): void {
    void this.hookCwd()
      .then((cwd) =>
        this.runner.fireAndForgetTrigger('SubagentStop', {
          matcherValue: ctx.agentName,
          cwd,
          sessionId: this.context.sessionId,
          inputData: {
            agentName: ctx.agentName,
            response: ctx.response,
            sessionTitle: this.sessionTitle,
          },
        }),
      )
      .catch(() => undefined);
  }
}
