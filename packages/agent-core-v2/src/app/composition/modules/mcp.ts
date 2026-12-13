import { ScopeActivation } from '#/_base/di/scope';
import { IAgentMcpService } from '#/agent/mcp/mcp';
import { AgentMcpService } from '#/agent/mcp/mcpService';
import type { CompositionModule } from '#/app/composition/module';
import { IMcpConfigEditor, McpConfigEditor } from '#/app/mcpConfig/configEditor';
import { IMcpConfigStore, McpConfigStore } from '#/app/mcpConfig/configStore';
import { AppMcpOAuthService, IMcpOAuthService } from '#/app/mcpConfig/oauthService';
import { IMcpOAuthStore, McpOAuthStoreAdapter } from '#/app/mcpConfig/oauthStore';
import { IMcpManagementService } from '#/app/mcpManagement/mcpManagement';
import { McpManagementService } from '#/app/mcpManagement/mcpManagementService';
import { IMcpRegistryService } from '#/app/mcpRegistry/mcpRegistry';
import { McpRegistryService } from '#/app/mcpRegistry/mcpRegistryService';

export function mcpModule(): CompositionModule {
  return {
    name: 'mcp',
    app: (add) => {
      add(IMcpOAuthStore, McpOAuthStoreAdapter, ScopeActivation.OnScopeCreated, 'mcpConfig');
      add(IMcpOAuthService, AppMcpOAuthService, ScopeActivation.OnScopeCreated, 'mcpConfig');
      add(IMcpConfigStore, McpConfigStore, ScopeActivation.OnScopeCreated, 'mcpConfig');
      add(IMcpConfigEditor, McpConfigEditor, ScopeActivation.OnDemand, 'mcpConfig');
      add(IMcpRegistryService, McpRegistryService, ScopeActivation.OnScopeCreated, 'mcpRegistry');
      add(IMcpManagementService, McpManagementService, ScopeActivation.OnScopeCreated, 'mcpManagement');
    },
    agent: (add) => {
      add(IAgentMcpService, AgentMcpService, ScopeActivation.OnScopeCreated, 'mcp');
    },
  };
}
