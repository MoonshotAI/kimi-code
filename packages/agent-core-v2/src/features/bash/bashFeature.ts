import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IBashParserService } from './parser/bashParser';
import { BashParserService } from './parser/bashParserService';
import { IAgentShellCommandService } from './shellCommand/shellCommand';
import { AgentShellCommandService } from './shellCommand/shellCommandService';
import { IBashTool } from './tools/bash';
import { BashTool } from './tools/bashTool';

export class BashFeature extends Feature {
  static override readonly name = 'bash';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IBashParserService, BashParserService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentShellCommandService, AgentShellCommandService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(IBashTool, BashTool, {
      name: 'Bash',
      domain: 'os/backends',
      requiredEnvironmentCapabilities: ['process'],
    });
  }
}
