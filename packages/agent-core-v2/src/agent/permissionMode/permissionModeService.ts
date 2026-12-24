import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { parseBooleanEnv } from '#/_base/utils/env';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  permissionModePolicyViolation,
  type ManagedPermissionPolicy,
} from '#/app/managedPolicy/managedPolicy';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentLoopService } from '#/agent/loop/loop';
import { PermissionModeInjection } from '#/agent/permissionMode/injection/permissionModeInjection';
import { WarningIssued, profileManagedFallbackWarningsKey } from '#/agent/profile/profileOps';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { isProjectThreadAgent } from '#/features/project/projectTypes';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import {
  type AgentPermissionModeMember,
  ISessionPermissionModeCoordinator,
} from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { DEFAULT_PERMISSION_MODE_SECTION } from './configSection';
import { IAgentPermissionModeService, type PermissionModeChangedContext } from './permissionMode';
import {
  permissionModeConfiguredKey,
  permissionModeKey,
  PermissionSetMode,
} from './permissionModeOps';

export const PERMISSION_MODE_REMINDER_ENV = 'KIMI_CODE_PERMISSION_MODE_REMINDER';

export class AgentPermissionModeService
  extends Service
  implements IAgentPermissionModeService, AgentPermissionModeMember
{
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChangeMode = this._register(new Emitter<PermissionModeChangedContext>());
  readonly onDidChangeMode: Event<PermissionModeChangedContext> = this._onDidChangeMode.event;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionPermissionModeCoordinator
    private readonly coordinator: ISessionPermissionModeCoordinator | undefined,
    @ref(IAgentLoopService) private readonly loopRef: LiveRef<IAgentLoopService>,
    @ref(ISessionRunGate) private readonly runGate: LiveRef<ISessionRunGate>,
    @IConfigService private readonly configService: IConfigService | undefined,
    @IAgentReminderService reminder: IAgentReminderService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IBootstrapService bootstrap: IBootstrapService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    this.agentState.contributeState(permissionModeKey);
    this.agentState.contributeState(permissionModeConfiguredKey);
    this.agentState.contributeState(profileManagedFallbackWarningsKey);
    if (this.coordinator !== undefined) {
      this._register(this.coordinator.join(this));
    }
    if (parseBooleanEnv(bootstrap.getEnv(PERMISSION_MODE_REMINDER_ENV)) !== false) {
      this._register(new PermissionModeInjection(this, reminder, this.agentState, isProjectThreadAgent(this.scopeContext.meta)));
    }
    if (this.dispatcher.afterRestore !== undefined) {
      this._register(
        this.dispatcher.afterRestore('permissionMode.managed', () => {
          if (this.hasManagedConstraint) this.alignMode();
        }),
      );
    }
  }

  get agentId(): string {
    return this.scopeContext.agentId;
  }

  get profileName(): string | undefined {
    return this.loopRef.current?.data().profileName;
  }

  private get policy(): ManagedPermissionPolicy {
    return this.managedPolicy?.policy?.permission ?? {};
  }

  private get pinnedMode(): PermissionMode | undefined {
    return this.managedPolicy?.managedConfig?.[DEFAULT_PERMISSION_MODE_SECTION] as
      | PermissionMode
      | undefined;
  }

  private get effectivePinnedMode(): PermissionMode | undefined {
    const pinned = this.pinnedMode;
    if (pinned === undefined) return undefined;
    return permissionModePolicyViolation(this.policy, pinned) === undefined ? pinned : undefined;
  }

  private get hasManagedConstraint(): boolean {
    return this.pinnedMode !== undefined || this.policy.allowedModes !== undefined;
  }

  private sessionConstraint() {
    return this.coordinator?.constraintFor?.(this);
  }

  private fallbackMode(): PermissionMode {
    const pinned = this.effectivePinnedMode;
    if (pinned !== undefined) return pinned;
    const allowed = this.policy.allowedModes;
    const sessionConstraint = this.sessionConstraint();
    if (allowed !== undefined && allowed.length > 0) {
      if (sessionConstraint?.allowedModes !== undefined) {
        const intersect = allowed.find((m) => sessionConstraint.allowedModes!.includes(m));
        if (intersect !== undefined) return intersect;
      }
      return allowed[0]!;
    }
    if (sessionConstraint?.fallbackMode !== undefined) return sessionConstraint.fallbackMode;
    if (sessionConstraint?.allowedModes !== undefined && sessionConstraint.allowedModes.length > 0) {
      return sessionConstraint.allowedModes[0]!;
    }
    return 'manual';
  }

  get mode(): PermissionMode {
    const raw = this.agentState.get(permissionModeKey);
    const violation = permissionModePolicyViolation(this.policy, raw, this.effectivePinnedMode);
    if (violation !== undefined) return this.fallbackMode();
    const sessionConstraint = this.sessionConstraint();
    if (
      sessionConstraint?.allowedModes !== undefined &&
      !sessionConstraint.allowedModes.includes(raw)
    ) {
      return this.fallbackMode();
    }
    return raw;
  }

  applyStartupDefault(): void {
    const configuredDefault = this.configService?.get<PermissionMode>(DEFAULT_PERMISSION_MODE_SECTION);
    if (this.hasManagedConstraint) {
      this.alignMode(configuredDefault);
      return;
    }
    if (!this.agentState.get(permissionModeConfiguredKey)) {
      const sessionConstraint = this.sessionConstraint();
      const candidate = configuredDefault ?? this.agentState.get(permissionModeKey);
      if (
        sessionConstraint?.allowedModes !== undefined &&
        !sessionConstraint.allowedModes.includes(candidate)
      ) {
        this.commitMode(this.fallbackMode());
        return;
      }
      if (configuredDefault !== undefined) {
        this.applyMode(configuredDefault);
      }
    }
  }

  alignMode(configuredDefault?: PermissionMode): void {
    const hasRestored = this.agentState.get(permissionModeConfiguredKey);
    const candidate = hasRestored
      ? this.agentState.get(permissionModeKey)
      : (configuredDefault ?? this.agentState.get(permissionModeKey));
    const violation = permissionModePolicyViolation(this.policy, candidate, this.effectivePinnedMode);
    if (violation === undefined) {
      if (!hasRestored && configuredDefault !== undefined) this.applyMode(configuredDefault);
      return;
    }
    const fallback = this.fallbackMode();
    const message = `${hasRestored ? 'Restored' : 'Configured'} permission mode "${candidate}" is blocked by managed policy (${violation}); using "${fallback}".`;
    this.agentState.get(profileManagedFallbackWarningsKey).add(message);
    void this.dispatcher.dispatch(
      new WarningIssued({
        agentId: this.scopeContext.agentId,
        code: 'managed-policy-fallback',
        message,
      }),
    );
    this.commitMode(fallback);
  }

  setMode(mode: PermissionMode): void {
    this.runGate.current?.begin();
    this.applyMode(mode);
  }

  private applyMode(mode: PermissionMode): void {
    const violation = permissionModePolicyViolation(this.policy, mode, this.effectivePinnedMode);
    if (violation !== undefined) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(violation),
      );
    }
    const sessionConstraint = this.sessionConstraint();
    if (
      sessionConstraint?.allowedModes !== undefined &&
      !sessionConstraint.allowedModes.includes(mode)
    ) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        sessionConstraint.reason ??
          `Permission mode "${mode}" is not allowed in this session (allowed: ${sessionConstraint.allowedModes.join(', ')}).`,
      );
    }
    this.commitMode(mode);
  }

  private commitMode(mode: PermissionMode): void {
    const previousMode = this.agentState.get(permissionModeKey);
    const changed = mode !== previousMode;
    if (!changed && this.agentState.get(permissionModeConfiguredKey)) return;
    void this.dispatcher.dispatch(
      new PermissionSetMode({ agentId: this.scopeContext.agentId, mode }),
    );
    void this.dispatcher.dispatch(
      new AgentStatusUpdated({ agentId: this.scopeContext.agentId, permission: mode }),
    );
    if (changed) this._onDidChangeMode.fire({ mode, previousMode });
  }

  setModeAndBroadcast(mode: PermissionMode): void {
    const wasYolo = this.mode === 'yolo';
    const wasAuto = this.mode === 'auto';
    this.setMode(mode);
    if (this.scopeContext.agentId === MAIN_AGENT_ID) {
      this.coordinator?.broadcast(mode);
    }
    const yoloEnabled = this.mode === 'yolo';
    if (yoloEnabled !== wasYolo) {
      this.telemetry.track2('yolo_toggle', { enabled: yoloEnabled });
    }
    const afkEnabled = this.mode === 'auto';
    if (afkEnabled !== wasAuto) {
      this.telemetry.track2('afk_toggle', { enabled: afkEnabled });
    }
  }
}
