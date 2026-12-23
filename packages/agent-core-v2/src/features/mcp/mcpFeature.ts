import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IAgentMcpService } from './agent/mcp';
import { AgentMcpService } from './agent/mcpService';
import { IMcpConfigEditor, McpConfigEditor } from './app/mcpConfig/configEditor';
import { IMcpConfigStore, McpConfigStore } from './app/mcpConfig/configStore';
import { AppMcpOAuthService, IMcpOAuthService } from './app/mcpConfig/oauthService';
import { IMcpOAuthStore, McpOAuthStoreAdapter } from './app/mcpConfig/oauthStore';
import { IMcpManagementService } from './app/mcpManagement/mcpManagement';
import { McpManagementService } from './app/mcpManagement/mcpManagementService';
import { IMcpRegistryService } from './app/mcpRegistry/mcpRegistry';
import { McpRegistryService } from './app/mcpRegistry/mcpRegistryService';

export class McpFeature extends Feature {
  static override readonly name = 'mcp';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IMcpOAuthStore, McpOAuthStoreAdapter, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IMcpOAuthService, AppMcpOAuthService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IMcpConfigStore, McpConfigStore, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IMcpConfigEditor, McpConfigEditor, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.App, IMcpRegistryService, McpRegistryService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IMcpManagementService, McpManagementService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentMcpService, AgentMcpService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
