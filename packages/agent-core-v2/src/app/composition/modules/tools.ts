import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/scope';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { AgentToolActivationService } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { AgentToolDedupeService } from '#/agent/toolDedupe/toolDedupeService';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { AgentToolExecutorService } from '#/agent/toolExecutor/toolExecutorService';
import { IAgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipeline';
import { AgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipelineService';
import { BuiltinToolAssemblyService, IBuiltinToolAssemblyService } from '#/agent/toolRegistry/builtinToolAssemblyService';
import type { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncation';
import { ToolResultTruncationService } from '#/agent/toolResultTruncation/toolResultTruncationService';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { AgentUserToolService } from '#/agent/userTool/userToolService';
import type { CompositionModule } from '#/app/composition/module';

export function toolRuntimeModule(tools: readonly AgentToolContribution[]): CompositionModule {
  return {
    name: 'tools',
    app: (add) => {
      add(
        IBuiltinToolAssemblyService,
        new SyncDescriptor(BuiltinToolAssemblyService, [tools]),
        ScopeActivation.OnScopeCreated,
        'toolRegistry',
      );
    },
    agent: (add) => {
      add(IAgentToolDedupeService, AgentToolDedupeService, ScopeActivation.OnScopeCreated, 'toolDedupe');
      add(IAgentToolExecutorService, AgentToolExecutorService, ScopeActivation.OnScopeCreated, 'toolExecutor');
      add(IAgentToolResultPipelineService, AgentToolResultPipelineService, ScopeActivation.OnScopeCreated, 'toolResultPipeline');
      add(IAgentToolResultTruncationService, ToolResultTruncationService, ScopeActivation.OnScopeCreated, 'toolResultTruncation');
      add(IAgentToolActivationService, AgentToolActivationService, ScopeActivation.OnScopeCreated, 'toolActivation');
      add(IAgentToolRegistryService, AgentToolRegistryService, ScopeActivation.OnScopeCreated, 'toolRegistry');
      add(IAgentUserToolService, AgentUserToolService, ScopeActivation.OnScopeCreated, 'userTool');
      for (const { id, ctor, options } of tools) {
        add(id, ctor, ScopeActivation.OnScopeCreated, options.domain ?? 'unknown');
      }
    },
  };
}
