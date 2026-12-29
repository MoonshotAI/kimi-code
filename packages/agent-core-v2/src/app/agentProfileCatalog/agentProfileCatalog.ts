import type { ILogger } from '#/_base/log/log';
import type { IHostProcessService } from '#/os/interface/hostProcess';

export const DEFAULT_AGENT_PROFILE_NAME = 'agent';

export interface AgentProfilePromptPrefixContext {
  readonly cwd: string;
  readonly process: IHostProcessService;
  readonly environmentId: string;
  readonly log?: ILogger;
}

export interface AgentProfileContext {
  readonly cwd?: string;
  readonly productName?: string;
  readonly replyRendering?: string;
  readonly builtinInstructions?: string;
  readonly organizationInstructions?: string;
}

export interface EnvironmentDisclosureSnapshot {
  readonly cwd: string;
}

export interface SystemPromptRenderResult {
  readonly text: string;
  readonly environment: EnvironmentDisclosureSnapshot;
  readonly builtinInstructionsApplied?: boolean;
}

export interface AgentProfile {
  readonly name: string;
  readonly description?: string;
  readonly whenToUse?: string;
  readonly override?: boolean;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly subagents?: readonly string[];
  readonly renderSystemPrompt: (context: AgentProfileContext) => SystemPromptRenderResult;
  readonly promptPrefix?: (ctx: AgentProfilePromptPrefixContext) => Promise<string>;
}
