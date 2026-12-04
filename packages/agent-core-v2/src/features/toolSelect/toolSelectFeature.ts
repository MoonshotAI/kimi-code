import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';
import { ISelectToolsTool } from '#/features/toolSelect/tools/select-tools/select-tools';
import { SelectToolsTool } from '#/features/toolSelect/tools/select-tools/selectToolsTool';
import { IAgentToolSelectService, SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { IAgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncements';
import { AgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncementsService';
import { AgentToolSelectService } from '#/features/toolSelect/toolSelectService';

export class ToolSelectFeature extends Feature {
  static override readonly name = 'toolSelect';

  constructor() {
    super();
    this.contributeAgentService(IAgentToolSelectService, AgentToolSelectService);
    this.contributeAgentService(IAgentToolSelectAnnouncementsService, AgentToolSelectAnnouncementsService);
    this.contributeTool(ISelectToolsTool, SelectToolsTool, {
      name: SELECT_TOOLS_TOOL_NAME,
      domain: 'toolSelect',
    });
  }
}

registerFeature(ToolSelectFeature);
