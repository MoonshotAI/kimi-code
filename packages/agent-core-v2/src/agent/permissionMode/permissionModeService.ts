import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import { parseBooleanEnv } from '#/_base/utils/env';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  permissionModePolicyViolation,
  type ManagedPermissionPolicy,
} from '#/app/managedPolicy/managedPolicy';
import { Error2 } from '#/errors';
import { PermissionModeInjection } from '#/agent/permissionMode/injection/permissionModeInjection';
import { WarningIssued, profileManagedFallbackWarningsKey } from '#/agent/profile/profileOps';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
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

export class AgentPermissionModeService extends Service implements IAgentPermissionModeService {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChangeMode = this._register(new Emitter<PermissionModeChangedContext>());
  readonly onDidChangeMode: Event<PermissionModeChangedContext> = this._onDidChangeMode.event;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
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
    if (parseBooleanEnv(bootstrap.getEnv(PERMISSION_MODE_REMINDER_ENV)) !== false) {
      this._register(new PermissionModeInjection(this, reminder, this.agentState));
    }
    if (this.dispatcher.hooks?.onDidRestore !== undefined) {
      this._register(
        this.dispatcher.hooks.onDidRestore.register('permissionMode.managed', async (_ctx, next) => {
          if (this.hasManagedConstraint) this.alignMode();
          await next();
        }),
      );
    }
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

  private fallbackMode(): PermissionMode {
    const pinned = this.effectivePinnedMode;
    if (pinned !== undefined) return pinned;
    const allowed = this.policy.allowedModes;
    if (allowed !== undefined && allowed.length > 0) return allowed[0]!;
    return 'manual';
  }

  get mode(): PermissionMode {
    const raw = this.agentState.get(permissionModeKey);
    const violation = permissionModePolicyViolation(this.policy, raw, this.effectivePinnedMode);
    return violation === undefined ? raw : this.fallbackMode();
  }

  alignMode(configuredDefault?: PermissionMode): void {
    const hasRestored = this.agentState.get(permissionModeConfiguredKey);
    const candidate = hasRestored
      ? this.agentState.get(permissionModeKey)
      : (configuredDefault ?? this.agentState.get(permissionModeKey));
    const violation = permissionModePolicyViolation(this.policy, candidate, this.effectivePinnedMode);
    if (violation === undefined) {
      if (!hasRestored && configuredDefault !== undefined) this.setMode(configuredDefault);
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
    const violation = permissionModePolicyViolation(this.policy, mode, this.effectivePinnedMode);
    if (violation !== undefined) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(violation),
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
      this.agentLifecycle.broadcastPermissionMode(mode);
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

registerScopedService(
  LifecycleScope.Agent,
  IAgentPermissionModeService,
  AgentPermissionModeService,
  ScopeActivation.OnScopeCreated,
  'permissionMode',
);
