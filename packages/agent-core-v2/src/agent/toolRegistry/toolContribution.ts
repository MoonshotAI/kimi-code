import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import { collection } from '#/_base/di/collection';
import type {
  AgentTool,
  AnyNativeExecutableTool,
  ToolDisclosure,
  ToolSource,
} from '#/tool/toolContract';
import type { EnvironmentCapability } from '#/environment/environment';

export type AnyAgentTool = AgentTool<any> | (AnyNativeExecutableTool & { readonly _serviceBrand: undefined });

export type AgentToolCtor<T extends AnyAgentTool = AnyAgentTool> = new (...args: any[]) => T;

export interface AgentToolContributionOptions {
  readonly name: string;
  readonly source?: ToolSource;
  readonly disclosure?: ToolDisclosure;
  readonly when?: (accessor: ServicesAccessor) => boolean;
  readonly requiredEnvironmentCapabilities?: readonly EnvironmentCapability[];
  readonly domain?: string;
}

export interface AgentToolContribution<T extends AnyAgentTool = AnyAgentTool> {
  readonly id: ServiceIdentifier<T>;
  readonly ctor: AgentToolCtor<T>;
  readonly options: AgentToolContributionOptions;
}

export const AgentToolContribution = collection<AgentToolContribution>('agent-tool');
