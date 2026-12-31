import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { defineState } from '#/state/state';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { extendWorkspaceWithSkillRoots } from '#/tool/path-access';

import { IAgentMediaToolsRegistrar } from './mediaTools';
import { IAgentReadMediaModeService } from './readMediaMode';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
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
    @IAgentReadMediaModeService private readonly readMediaMode: IAgentReadMediaModeService,
    @ISessionSkillCatalog private readonly skillCatalog?: ISessionSkillCatalog,
    @IAgentPermissionRulesService private readonly permissionRules?: IAgentPermissionRulesService,
  ) {
    super();
    this.states.contributeState(mediaRegisteredKeyKey);
    this.refresh();
    this._register(eventBus.subscribe(AgentStatusUpdated, () => this.refresh()));
    this._register(
      dispatcher.afterRestore('media', () => {
        this.refresh();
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
    const registersMediaTool = this.readMediaMode.registersMediaTool();
    const key = [
      identityKey,
      inspected?.status,
      inspected?.host?.pathClass,
      String(hasEnvironmentFs),
      String(registersMediaTool),
    ].join('|');
    if (key === this.registeredKey) return;
    this.registeredKey = key;
    this.registration?.dispose();
    this.registration = undefined;
    if (!registersMediaTool) return;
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
      permissionRules: this.permissionRules,
    });
  }
}
