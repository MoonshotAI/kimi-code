/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { allowMissing } from '#/_base/utils/allowMissing';
import type { EnvironmentDisclosureSnapshot } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { AgentEvent2, registerEvent2Class } from '#/app/event/event2';
import { defineState } from '#/state/state';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';


export {
  EMPTY_LOOP_PROFILE,
  type ProfileBindingSnapshot,
  reduceLoopActiveTools,
  reduceLoopConfigUpdate,
  reduceLoopProfileBind,
} from './profileReducer';

const profileBindSchema = z.object({
  agentId: z.string(),
  modelAlias: z.string().optional(),
  profileName: z.string().optional(),
  thinkingEffort: allowMissing(z.custom<ThinkingEffort>()),
  systemPrompt: z.string(),
  toolDescriptions: z.record(z.string(), z.string()).optional(),
  environmentDisclosure: z.custom<EnvironmentDisclosureSnapshot>().optional(),
  renderGeneration: z.number().optional(),
  agentsMdPaths: z.array(z.string()).readonly().optional(),
  activeToolNames: z.array(z.string()).readonly().optional(),
  disallowedTools: z.array(z.string()).readonly(),
  subagents: z.array(z.string()).readonly().optional(),
});

export class ProfileBind extends AgentEvent2<z.infer<typeof profileBindSchema>> {
  static override readonly type = 'profile.bind';
  static override readonly durable = true;
  static override readonly schema = profileBindSchema;
}
export interface ProfileBind {
  readonly agentId: string;
  readonly modelAlias?: string;
  readonly profileName?: string;
  readonly thinkingEffort: ThinkingEffort;
  readonly systemPrompt: string;
  readonly toolDescriptions?: Readonly<Record<string, string>>;
  readonly environmentDisclosure?: EnvironmentDisclosureSnapshot;
  readonly renderGeneration?: number;
  readonly agentsMdPaths?: readonly string[];
  readonly activeToolNames?: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly subagents?: readonly string[];
}

const configUpdateSchema = z.object({
  agentId: z.string(),
  modelAlias: z.string().optional(),
  profileName: z.string().optional(),
  thinkingEffort: z.custom<ThinkingEffort>().optional(),
  thinkingLevel: z.custom<ThinkingEffort>().optional(),
  systemPrompt: z.string().optional(),
  environmentDisclosure: z.custom<EnvironmentDisclosureSnapshot>().optional(),
  renderGeneration: z.number().optional(),
  agentsMdPaths: z.array(z.string()).readonly().optional(),
  disallowedTools: z.array(z.string()).readonly().optional(),
});

export type ConfigUpdatePayload = z.infer<typeof configUpdateSchema>;

export class ConfigUpdate extends AgentEvent2<ConfigUpdatePayload> {
  static override readonly type = 'config.update';
  static override readonly durable = true;
  static override readonly schema = configUpdateSchema;
}
export interface ConfigUpdate {
  readonly agentId: string;
  readonly modelAlias?: string;
  readonly profileName?: string;
  readonly thinkingEffort?: ThinkingEffort;
  readonly thinkingLevel?: ThinkingEffort;
  readonly systemPrompt?: string;
  readonly environmentDisclosure?: EnvironmentDisclosureSnapshot;
  readonly renderGeneration?: number;
  readonly agentsMdPaths?: readonly string[];
  readonly disallowedTools?: readonly string[];
}

const toolsSetActiveToolsSchema = z.object({
  agentId: z.string(),
  names: z.array(z.string()).readonly(),
});

export class ToolsSetActiveTools extends AgentEvent2<z.infer<typeof toolsSetActiveToolsSchema>> {
  static override readonly type = 'tools.set_active_tools';
  static override readonly durable = true;
  static override readonly schema = toolsSetActiveToolsSchema;
}
export interface ToolsSetActiveTools {
  readonly agentId: string;
  readonly names: readonly string[];
}

const toolsResetActiveToolsSchema = z.object({ agentId: z.string() });

export class ToolsResetActiveTools extends AgentEvent2<
  z.infer<typeof toolsResetActiveToolsSchema>
> {
  static override readonly type = 'tools.reset_active_tools';
  static override readonly durable = true;
  static override readonly schema = toolsResetActiveToolsSchema;
}
export interface ToolsResetActiveTools {
  readonly agentId: string;
}

export interface WarningIssuedPayload {
  readonly agentId: string;
  readonly message: string;
  readonly code?: string;
}

export class WarningIssued extends AgentEvent2<WarningIssuedPayload> {
  static override readonly type = 'warning';
  static override readonly observable = true;
}
export interface WarningIssued extends WarningIssuedPayload {}

export const profileManagedFallbackWarningsKey = defineState<Set<string>>(
  'profile.managedFallbackWarnings',
  () => new Set<string>(),
);

export interface ProfileUpdatePlan {
  readonly config?: ConfigUpdatePayload;
  readonly tools?: ToolsSetActiveTools | ToolsResetActiveTools;
}

export type ActiveToolsState = readonly string[] | undefined;

registerEvent2Class(ProfileBind);
registerEvent2Class(ConfigUpdate);
registerEvent2Class(ToolsSetActiveTools);
registerEvent2Class(ToolsResetActiveTools);
