import type { AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { DEFAULT_SUBAGENT_PROFILE_NAME } from '#/session/agentLifecycle/profile/profiles';
import type { SubagentModelSource } from './configSection';

export const DEFAULT_PROFILE_NAME = DEFAULT_SUBAGENT_PROFILE_NAME;

export interface SubagentSpawnPlanInput {
  readonly callerAgentId: string;
  readonly profileName?: string;
  readonly model?: string;
}

export interface SubagentSpawnPlan {
  readonly profileName: string;
  readonly profile?: AgentProfile;
  readonly model: string;
  readonly modelSource?: SubagentModelSource;
  readonly thinking?: string;
}

export interface SpawnSubagentOptions {
  readonly callerAgentId: string;
  readonly plan: SubagentSpawnPlan;
  readonly labels?: Readonly<Record<string, string>>;
  readonly prompt: string;
}

export interface SpawnedSubagent {
  readonly agentId: string;
  readonly profileName: string;
  readonly model: string;
  readonly modelSource?: SubagentModelSource;
  readonly promptText: string;
}
