import type { ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import type { BindAgentInput } from '#/agent/profile/profile';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentPlanService } from '#/features/plan/plan';
import { IAgentPluginDevService } from '#/features/plugin/agent/pluginDevMode';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { IAgentTowerService, towerEnterFailureMessage } from '#/features/tower/tower';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import type { SessionAgentConfigPartial } from '#/app/sessionLegacy/sessionProtocol';

import { ErrorCode } from '../protocol/error-codes';
import { ensureMainAgent } from '../mainAgent';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export const agentConfigErrors = {
  [ErrorCode.AUTH_MODEL_NOT_RESOLVED]: {},
  [ErrorCode.GOAL_ALREADY_EXISTS]: {},
  [ErrorCode.GOAL_NOT_FOUND]: {},
  [ErrorCode.GOAL_STATUS_INVALID]: {},
  [ErrorCode.GOAL_NOT_RESUMABLE]: {},
  [ErrorCode.GOAL_OBJECTIVE_EMPTY]: {},
  [ErrorCode.GOAL_OBJECTIVE_TOO_LONG]: {},
  [ErrorCode.GOAL_UNSUPPORTED_AGENT]: {},
} as const;

export async function creationMainAgentBinding(
  core: Scope,
  agentConfig: SessionAgentConfigPartial & { readonly profile?: string },
): Promise<BindAgentInput | undefined> {
  const model =
    agentConfig.model !== undefined && agentConfig.model !== ''
      ? agentConfig.model
      : await bindableDefaultModel(core);
  if (model === undefined) {
    if (agentConfig.profile !== undefined || agentConfig.thinking !== undefined) {
      throw sessionModelMissing();
    }
    return undefined;
  }
  return {
    profile: agentConfig.profile ?? DEFAULT_AGENT_PROFILE_NAME,
    model,
    thinking: agentConfig.thinking,
    strictThinking: agentConfig.thinking !== undefined,
  };
}

async function bindableDefaultModel(core: Scope): Promise<string | undefined> {
  const models = core.accessor.get(IProviderCatalogService);
  await models.ready;
  const model = models.getDefaultModelId();
  if (model === undefined || model === '') return undefined;
  try {
    models.get(model);
    return model;
  } catch {
    return undefined;
  }
}

export function applyThinking(loop: IAgentLoopService, level: string): void {
  if (!loop.hasModel()) throw sessionModelMissing();
  loop.setThinking(level);
}

function sessionModelMissing(): Error2 {
  return new Error2(
    ErrorCodes.AUTH_MODEL_NOT_RESOLVED,
    'no model is available for the session; configure a model first',
  );
}

export async function applySessionAgentConfig(
  core: Scope,
  sessionId: string,
  agentConfig: SessionAgentConfigPartial,
): Promise<void> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  }
  await applyAgentConfigToSession(session, agentConfig);
}

export async function applyAgentConfigToSession(
  session: ISessionScopeHandle,
  agentConfig: SessionAgentConfigPartial,
): Promise<void> {
  const agent = await ensureMainAgent(session);

  const loop = agent.accessor.get(IAgentLoopService);
  if (agentConfig.model !== undefined && agentConfig.model !== '') {
    await loop.setModel(agentConfig.model);
  }
  if (agentConfig.thinking !== undefined) {
    applyThinking(loop, agentConfig.thinking);
  }
  if (agentConfig.permission_mode !== undefined) {
    session.accessor
      .get(ISessionPermissionModeCoordinator)
      .broadcast(agentConfig.permission_mode as PermissionMode);
  }
  if (agentConfig.plan_mode !== undefined) {
    const plan = agent.accessor.get(IAgentPlanService);
    const active = (await plan.status()) !== null;
    if (active !== agentConfig.plan_mode) {
      if (agentConfig.plan_mode) await plan.enter();
      else plan.exit();
    }
  }
  if (agentConfig.swarm_mode !== undefined) {
    const swarm = agent.accessor.get(IAgentSwarmService);
    if (swarm.isActive !== agentConfig.swarm_mode) {
      if (agentConfig.swarm_mode) swarm.enter('manual');
      else swarm.exit();
    }
  }
  if (agentConfig.tower_mode !== undefined) {
    const tower = agent.accessor.get(IAgentTowerService);
    if (agentConfig.tower_mode) {
      const result = await tower.enter(agentConfig.tower_base);
      if (!result.entered) {
        throw new Error2(
          ErrorCodes.SESSION_TOWER_MODE_INVALID,
          towerEnterFailureMessage(result),
        );
      }
    } else {
      await tower.exit();
    }
  }
  if (agentConfig.plugin_dev_mode !== undefined) {
    await agent.accessor.get(IAgentPluginDevService).setActive(agentConfig.plugin_dev_mode);
  }
  if (agentConfig.goal_objective !== undefined && agentConfig.goal_control !== 'edit') {
    await agent.accessor
      .get(IAgentGoalService)
      .createGoal({ objective: agentConfig.goal_objective });
  }
  if (agentConfig.goal_control !== undefined) {
    const goal = agent.accessor.get(IAgentGoalService);
    switch (agentConfig.goal_control) {
      case 'pause':
        await goal.pauseGoal({});
        break;
      case 'resume':
        await goal.resumeGoal({ continueIfPaused: true, continueIfBlocked: true });
        break;
      case 'cancel':
        await goal.cancelGoal({});
        break;
      case 'edit':
        await goal.editGoalObjective({ objective: agentConfig.goal_objective ?? '' });
        break;
    }
  }
}
