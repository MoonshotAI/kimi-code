import {
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentPermissionModeService,
  IConfigService,
  IManagedPolicyService,
  IProviderCatalogService,
  MAIN_AGENT_ID,
  modelPolicyViolation,
  permissionModePolicyViolation,
  requiresStrictThinkingValidation,
  type Model,
  type PermissionMode,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { DEFAULT_PERMISSION_MODE_SECTION } from '@moonshot-ai/agent-core-v2/features/permission/agent/permissionMode/configSection';
import { DEFAULT_MODEL_SECTION, THINKING_SECTION } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection';
import { resolveThinkingEffortForModel, type ThinkingDefaults } from '@moonshot-ai/core/llm/thinking';

export interface EngineChoices {
  allowsModel(alias: string): boolean;
  allowsPermission(mode: PermissionMode): boolean;
  currentPermission(sessionId: string): PermissionMode | undefined;
  startingThinking(alias: string): string | undefined;
}

export function engineChoices(core: Scope): EngineChoices {
  const modelOf = (alias: string): Model | undefined => {
    try {
      return core.accessor.get(IProviderCatalogService).get(alias);
    } catch {
      return undefined;
    }
  };
  return {
    allowsModel: (alias) => {
      const { managedConfig, policy } = core.accessor.get(IManagedPolicyService);
      const pinned = managedConfig[DEFAULT_MODEL_SECTION];
      if (typeof pinned === 'string' && pinned.length > 0 && alias !== pinned) return false;
      const model = modelOf(alias);
      return modelPolicyViolation(policy.models ?? {}, {
        alias,
        id: model?.id,
        providerName: model?.providerName,
        providerType: model?.providerType,
      }) === undefined;
    },
    allowsPermission: (mode) => {
      const { managedConfig, policy } = core.accessor.get(IManagedPolicyService);
      const permission = policy.permission ?? {};
      const pinned = managedConfig[DEFAULT_PERMISSION_MODE_SECTION] as PermissionMode | undefined;
      const honoured = pinned !== undefined && permissionModePolicyViolation(permission, pinned) === undefined ? pinned : undefined;
      return permissionModePolicyViolation(permission, mode, honoured) === undefined;
    },
    currentPermission: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentPermissionModeService).mode,
    startingThinking: (alias) => {
      const model = modelOf(alias);
      if (model === undefined) return undefined;
      return resolveThinkingEffortForModel(
        undefined,
        core.accessor.get(IConfigService).get<ThinkingDefaults | undefined>(THINKING_SECTION),
        model.spec,
        requiresStrictThinkingValidation(core.accessor.get(IProviderCatalogService), model.protocol, model.providerType),
      );
    },
  };
}
