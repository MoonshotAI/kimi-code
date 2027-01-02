import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ILogService } from '#/_base/log/log';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { McpOAuthService } from '#/mcpCore/oauth/service';

import { IMcpOAuthStore } from './oauthStore';

export const IMcpOAuthService: ServiceIdentifier<McpOAuthService> =
  createDecorator<McpOAuthService>('mcpOAuthService');

export class AppMcpOAuthService extends McpOAuthService {
  constructor(
    @IMcpOAuthStore store: IMcpOAuthStore,
    @IAgentIdentity identity: IAgentIdentity,
    @ILogService log: ILogService,
  ) {
    super({
      store,
      resolveClientName: () => identity.current().slug,
      log,
    });
    void identity
      .resolved()
      .then(() => {
        const sweep = this.sweepProactiveRefresh();
        this.trackBackgroundTask(sweep);
        return sweep;
      })
      .catch((error: unknown) => {
        log.warn(`mcp oauth proactive-refresh sweep failed: ${String(error)}`);
      });
  }
}
