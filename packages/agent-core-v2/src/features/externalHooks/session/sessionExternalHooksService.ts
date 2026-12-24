import { Service } from '#/_base/di/service';
import { IntervalTimer } from '#/_base/utils/timer';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
import {
  ISessionAgentProfileCatalog,
} from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import {
  type AgentTaskStartHookContext,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
} from '#/features/subagent/session/subagent';
import {
  type SessionCloseReason,
  type SessionCreateSource,
} from '#/project/sessionLifecycle/sessionLifecycle';

import { IExternalHooksRunnerService } from '../app/externalHooksRunner';
import { collectAdditionalContext } from '../internal/matchHooks';
import { sessionStartHookEntry } from '../internal/sessionStart';
import { ISessionExternalHooksService } from './sessionExternalHooks';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

type SessionStartHookSource = Exclude<SessionCreateSource, 'fork' | 'reclaimed'>;
type SessionEndHookReason = Exclude<SessionCloseReason, 'reclaim'>;

const HEARTBEAT_INTERVAL_MS = 60_000;

export class SessionExternalHooksService
  extends Service
  implements ISessionExternalHooksService
{
  declare readonly _serviceBrand: undefined;

  private sessionTitle: string | undefined;
  private lastEffectiveCwd: string | undefined;
  private readonly createdAt = Date.now();

  constructor(
    @ISessionContext private readonly context: ISessionContext,
    @ISessionManager lifecycle: ISessionManager,
    @ISessionSubagentService subagents: ISessionSubagentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @ISessionAgentProfileCatalog private readonly profiles: ISessionAgentProfileCatalog,
    @IProviderCatalogService private readonly models: IProviderCatalogService,
    @IAgentLifecycleService private readonly agents: IAgentLifecycleService,
    @IExternalHooksRunnerService private readonly runner: IExternalHooksRunnerService,
  ) {
    super();
    void this.metadata
      .read()
      .then((meta) => {
        this.sessionTitle = meta.title;
        this.lastEffectiveCwd ??= this.metadata.effectiveCwd;
      })
      .catch(() => undefined);
    this._register(
      this.metadata.onDidChangeMetadata((event) => {
        if (
          event.changed.includes('cwd') ||
          event.changed.includes('environmentCwd') ||
          event.changed.includes('environmentId')
        ) {
          this.notifyCwdChanged(this.metadata.effectiveCwd);
        }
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
            this.triggerSessionStart(event.source).finally(() => this.settleSessionStart()),
          );
        }),
      );
    }
    const onWillClose = lifecycle.onWillCloseSession;
    if (onWillClose !== undefined) {
      this._register(
        onWillClose((event) => {
          if (event.sessionId !== this.context.sessionId || event.reason === 'reclaim' || event.suppressExternalHooks === true) return;
          event.waitUntil(this.triggerSessionEnd(event.reason));
        }),
      );
    }
    this._register(
      subagents.onWillStartAgentTask((ctx) => this.runSubagentStart(ctx)),
    );
    this._register(subagents.onDidStopAgentTask((ctx) => this.notifySubagentStop(ctx)));
    this._register({ dispose: () => this.settleSessionStart() });

    void this.runner.ready
      .then(() => this.syncHeartbeat())
      .catch(() => undefined);
    this._register(this.runner.onDidReload(() => this.syncHeartbeat()));
  }

  private readonly heartbeat = this._register(new IntervalTimer({ unref: true }));

  private syncHeartbeat(): void {
    try {
      if (this.runner.hasHooksFor('SessionHeartbeat')) {
        this.heartbeat.cancelAndSet(() => this.tickHeartbeat(), HEARTBEAT_INTERVAL_MS);
      } else {
        this.heartbeat.cancel();
      }
    } catch {}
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

  notifyCwdChanged(nextCwd: string): void {
    if (nextCwd.length === 0) return;
    if (this.lastEffectiveCwd === undefined) {
      this.lastEffectiveCwd = nextCwd;
      return;
    }
    if (this.lastEffectiveCwd === nextCwd) return;
    const previousCwd = this.lastEffectiveCwd;
    this.lastEffectiveCwd = nextCwd;
    void this.runner
      .fireAndForgetTrigger('CwdChanged', {
        matcherValue: nextCwd,
        cwd: nextCwd,
        sessionId: this.context.sessionId,
        inputData: {
          previousCwd,
          cwd: nextCwd,
          sessionTitle: this.sessionTitle,
        },
      })
      .catch(() => undefined);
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
        model: this.models.getDefaultModelId(),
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
