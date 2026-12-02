import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { defineState } from '#/state/state';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AgentStatusUpdated } from '#/agent/usage/usageEvents';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { extendWorkspaceWithSkillRoots } from '#/tool/path-access';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReminderService } from '#/features/reminder/reminderService';

import { READ_MEDIA_MERGED_FLAG_ID } from './flag';
import { IAgentMediaToolsRegistrar } from './mediaTools';
import { registerMediaTools } from './registerMediaTools';
import { ISessionMediaStore } from './sessionMediaStore';

export const mediaRegisteredKeyKey = defineState<string | undefined>(
  'media.registeredKey',
  () => undefined as string | undefined,
);

export class AgentMediaToolsRegistrar extends Service implements IAgentMediaToolsRegistrar {
  declare readonly _serviceBrand: undefined;

  private registration: IDisposable | undefined;

  constructor(
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IEventBus eventBus: IEventBus,
    @IEventDispatcher dispatcher: IEventDispatcher,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionMediaStore private readonly attachmentStore: ISessionMediaStore,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IAgentLoopService private readonly loop?: IAgentLoopService,
    @IAgentReminderService private readonly reminder?: IAgentReminderService,
    @IFlagService private readonly flags?: IFlagService,
  ) {
    super();
    this.states.contributeState(mediaRegisteredKeyKey);
    const flagService = this.flags;
    if (flagService !== undefined) {
      let merged = flagService.enabled(READ_MEDIA_MERGED_FLAG_ID);
      this._register(flagService.onDidChangeFlags(() => {
        const next = flagService.enabled(READ_MEDIA_MERGED_FLAG_ID);
        if (next === merged) return;
        merged = next;
        if (this.loop?.hasPersistedState !== true) return;
        this.reminder?.notify(
          next
            ? 'The read_media_merged experiment is now ON. ReadMediaFile is no longer exposed; call Read({ path }) directly for images and videos. This overrides any earlier tool description saying Read only supports text files.'
            : 'The read_media_merged experiment is now OFF. Use ReadMediaFile for images and videos; Read only reads text files. This overrides any earlier tool description saying Read supports media files.',
          { variant: 'read_media_merged' },
        );
      }));
    }
    this.refresh();
    this._register(eventBus.subscribe(AgentStatusUpdated, () => this.refresh()));
    this._register(
      dispatcher.hooks.onDidRestore.register('media', async (_ctx, next) => {
        this.refresh();
        await next();
      }),
    );
    this._register(this.environment.onDidChange(() => this.refresh()));
    this._register(toDisposable(() => this.registration?.dispose()));
  }

  private get registeredKey(): string | undefined {
    return this.states.get(mediaRegisteredKeyKey);
  }

  private set registeredKey(value: string | undefined) {
    this.states.set(mediaRegisteredKeyKey, value);
  }

  private refresh(): void {
    const hasEnvironmentFs = this.environment.isAvailable(['fs']);
    const inspected = hasEnvironmentFs ? this.environment.inspect() : undefined;
    const identityKey = inspected === undefined ? 'session-attachments' : [
      inspected.identity.environmentId,
      inspected.identity.generation,
    ].join('|');
    const key = [
      identityKey,
      inspected?.status,
      inspected?.host?.pathClass,
      String(hasEnvironmentFs),
    ].join('|');
    if (key === this.registeredKey) return;
    this.registeredKey = key;
    this.registration?.dispose();
    const workspaceCtx = this.workspaceCtx;
    const skillCatalog = this.skillCatalog;
    const environment = this.environment;
    const pathClass = inspected?.host?.pathClass;
    this.registration = registerMediaTools(this.toolRegistry, {
      attachmentStore: this.attachmentStore,
      environment,
      workspace: {
        get workspaceDir() {
          return workspaceCtx.workDir;
        },
        get additionalDirs() {
          return extendWorkspaceWithSkillRoots(
            { workspaceDir: workspaceCtx.workDir, additionalDirs: workspaceCtx.additionalDirs },
            skillCatalog?.catalog.getSkillRoots() ?? [],
            pathClass,
          ).additionalDirs;
        },
      },
      telemetry: this.telemetry,
    });
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentMediaToolsRegistrar,
  AgentMediaToolsRegistrar,
  ScopeActivation.OnScopeCreated,
  'media',
);
