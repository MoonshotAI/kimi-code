import type { ReplayableStateKey } from '#/state/state';

import { fullCompactionKey, fullCompactionWireRangesKey } from '#/features/compaction/compactionOps';
import { interruptionReminderKey } from '#/features/interruptionReminder/interruptionReminderOps';
import { llmRequestTraceKey } from '#/agent/loop/llmRequestOps';
import { turnKey } from '#/agent/loop/turnOps';
import { mcpDiscoveryKey } from '#/features/mcp/agent/mcpDiscoveryOps';
import { mcpFailureKey } from '#/features/mcp/agent/mcpFailureOps';
import {
  permissionModeConfiguredKey,
  permissionModeKey,
} from '#/agent/permissionMode/permissionModeOps';
import { permissionRulesKey } from '#/agent/permissionRules/permissionRulesOps';
import { pluginSessionStartSnapshotKey } from '#/features/plugin/agent/agentPluginOps';
import { changeNotifierSnapshotKey } from '#/agent/changeNotifier/changeNotifierOps';
import { environmentBindingKey } from '#/agent/environmentBinding/environmentBindingOps';
import { workdirMoveStateKey } from '#/features/worktree/agent/workdirMoveOps';
import { taskKey } from '#/features/task/agent/taskOps';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { userToolKey } from '#/agent/userTool/userToolOps';
import { autoReviewAncestryKey, autoReviewCallDecisionsKey } from '#/features/autoReview/autoReviewEvents';
import { fileHistoryKey } from '#/features/fileHistory/fileHistoryOps';
import { planKey } from '#/features/plan/planOps';
import { swarmKey } from '#/features/swarm/swarmOps';
import { towerKey, towerOwnerKey } from '#/features/tower/towerOps';

export const BUILTIN_REPLAYABLE_STATE_KEYS: readonly ReplayableStateKey<any>[] = [
  fullCompactionKey,
  fullCompactionWireRangesKey,
  interruptionReminderKey,
  llmRequestTraceKey,
  turnKey,
  mcpDiscoveryKey,
  mcpFailureKey,
  permissionModeKey,
  permissionModeConfiguredKey,
  permissionRulesKey,
  pluginSessionStartSnapshotKey,
  changeNotifierSnapshotKey,
  environmentBindingKey,
  workdirMoveStateKey,
  taskKey,
  toolSelectKey,
  userToolKey,
  autoReviewAncestryKey,
  autoReviewCallDecisionsKey,
  fileHistoryKey,
  planKey,
  swarmKey,
  towerKey,
  towerOwnerKey,
];
