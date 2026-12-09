import { ScopeActivation } from '#/_base/di/instantiation';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import './configSection';
import {
  SUPERAGENT_ROUTER_PROFILE_NAME,
  SUPERAGENT_WORKER_PROFILE_NAME,
} from './execution/sessionHost';
import { ISuperAgentService, SuperAgentService } from './execution/superAgentService';
import { SUPERAGENT_FLAG_ID } from './flag';
import {
  markSuperAgentFeatureAssembled,
  withdrawSuperAgentFeatureAssembled,
} from './mode/superAgentModeAssembled';
import { IAgentSuperAgentModeService } from './mode/superAgentMode';
import './mode/superAgentModeService';
import { ROUTER_PROFILE } from './profiles/routerProfile';
import { WORKER_PROFILE } from './profiles/workerProfile';
import { ISuperAgentAcceptTool, SUPERAGENT_ACCEPT_TOOL_NAME } from './tools/accept/accept';
import { SuperAgentAcceptTool } from './tools/accept/acceptTool';
import { ISuperAgentAnswerTool, SUPERAGENT_ANSWER_TOOL_NAME } from './tools/answer/answer';
import { SuperAgentAnswerTool } from './tools/answer/answerTool';
import { ISuperAgentDispatchTool, SUPERAGENT_DISPATCH_TOOL_NAME } from './tools/dispatch/dispatch';
import { SuperAgentDispatchTool } from './tools/dispatch/dispatchTool';
import { ISuperAgentHandbackTool, SUPERAGENT_HANDBACK_TOOL_NAME } from './tools/handback/handback';
import { SuperAgentHandbackTool } from './tools/handback/handbackTool';
import { ISuperAgentModeExitTool, SUPERAGENT_MODE_EXIT_TOOL_NAME } from './tools/modeExit/modeExit';
import { SuperAgentModeExitTool } from './tools/modeExit/modeExitTool';
import { ISuperAgentReadTool, SUPERAGENT_READ_TOOL_NAME } from './tools/read/read';
import { SuperAgentReadTool } from './tools/read/readTool';
import {
  ISuperAgentRememberTool,
  SUPERAGENT_REMEMBER_TOOL_NAME,
} from './tools/remember/remember';
import { SuperAgentRememberTool } from './tools/remember/rememberTool';
import { ISuperAgentReplyTool, SUPERAGENT_REPLY_TOOL_NAME } from './tools/reply/reply';
import { SuperAgentReplyTool } from './tools/reply/replyTool';
import { ISuperAgentReportTool, SUPERAGENT_REPORT_TOOL_NAME } from './tools/report/report';
import { SuperAgentReportTool } from './tools/report/reportTool';
import { ISuperAgentRouteTool, SUPERAGENT_ROUTE_TOOL_NAME } from './tools/route/route';
import { SuperAgentRouteTool } from './tools/route/routeTool';
import { profileIs } from './tools/shared';
import { ISuperAgentSpaceTool, SUPERAGENT_SPACE_TOOL_NAME } from './tools/space/space';
import { SuperAgentSpaceTool } from './tools/space/spaceTool';
import { ISuperAgentStopTool, SUPERAGENT_STOP_TOOL_NAME } from './tools/stop/stop';
import { SuperAgentStopTool } from './tools/stop/stopTool';
import {
  ISuperAgentStopTicketTool,
  SUPERAGENT_STOP_TICKET_TOOL_NAME,
} from './tools/stopTicket/stopTicket';
import { SuperAgentStopTicketTool } from './tools/stopTicket/stopTicketTool';

export const SUPERAGENT_TOOL_NAMES = [
  SUPERAGENT_ROUTE_TOOL_NAME,
  SUPERAGENT_STOP_TOOL_NAME,
  SUPERAGENT_REPORT_TOOL_NAME,
  SUPERAGENT_REPLY_TOOL_NAME,
  SUPERAGENT_HANDBACK_TOOL_NAME,
  SUPERAGENT_READ_TOOL_NAME,
  SUPERAGENT_REMEMBER_TOOL_NAME,
  SUPERAGENT_DISPATCH_TOOL_NAME,
  SUPERAGENT_ACCEPT_TOOL_NAME,
  SUPERAGENT_SPACE_TOOL_NAME,
  SUPERAGENT_ANSWER_TOOL_NAME,
  SUPERAGENT_STOP_TICKET_TOOL_NAME,
  SUPERAGENT_MODE_EXIT_TOOL_NAME,
] as const;

function routerOnly(accessor: ServicesAccessor): boolean {
  return profileIs(accessor, SUPERAGENT_ROUTER_PROFILE_NAME);
}

function workerOnly(accessor: ServicesAccessor): boolean {
  return profileIs(accessor, SUPERAGENT_WORKER_PROFILE_NAME);
}

function modeOnly(accessor: ServicesAccessor): boolean {
  return accessor.get(IAgentSuperAgentModeService).isActive;
}

export class SuperAgentFeature extends Feature {
  static override readonly name = 'superagent';

  constructor(@IFlagService flags: IFlagService) {
    super();
    if (!flags.enabled(SUPERAGENT_FLAG_ID)) return;
    markSuperAgentFeatureAssembled(flags);
    this.onDispose(() => {
      withdrawSuperAgentFeatureAssembled(flags);
    });
    this.contributeService(LifecycleScope.App, ISuperAgentService, SuperAgentService, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeTool(ISuperAgentRouteTool, SuperAgentRouteTool, {
      name: SUPERAGENT_ROUTE_TOOL_NAME,
      domain: 'superagent',
      when: routerOnly,
    });
    this.contributeTool(ISuperAgentStopTool, SuperAgentStopTool, {
      name: SUPERAGENT_STOP_TOOL_NAME,
      domain: 'superagent',
      when: routerOnly,
    });
    this.contributeTool(ISuperAgentReadTool, SuperAgentReadTool, {
      name: SUPERAGENT_READ_TOOL_NAME,
      domain: 'superagent',
      when: (accessor) => routerOnly(accessor) || workerOnly(accessor),
    });
    this.contributeTool(ISuperAgentRememberTool, SuperAgentRememberTool, {
      name: SUPERAGENT_REMEMBER_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentReportTool, SuperAgentReportTool, {
      name: SUPERAGENT_REPORT_TOOL_NAME,
      domain: 'superagent',
      when: workerOnly,
    });
    this.contributeTool(ISuperAgentReplyTool, SuperAgentReplyTool, {
      name: SUPERAGENT_REPLY_TOOL_NAME,
      domain: 'superagent',
      when: workerOnly,
    });
    this.contributeTool(ISuperAgentHandbackTool, SuperAgentHandbackTool, {
      name: SUPERAGENT_HANDBACK_TOOL_NAME,
      domain: 'superagent',
      when: workerOnly,
    });
    this.contributeTool(ISuperAgentDispatchTool, SuperAgentDispatchTool, {
      name: SUPERAGENT_DISPATCH_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentAcceptTool, SuperAgentAcceptTool, {
      name: SUPERAGENT_ACCEPT_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentSpaceTool, SuperAgentSpaceTool, {
      name: SUPERAGENT_SPACE_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentAnswerTool, SuperAgentAnswerTool, {
      name: SUPERAGENT_ANSWER_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentStopTicketTool, SuperAgentStopTicketTool, {
      name: SUPERAGENT_STOP_TICKET_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeTool(ISuperAgentModeExitTool, SuperAgentModeExitTool, {
      name: SUPERAGENT_MODE_EXIT_TOOL_NAME,
      domain: 'superagent',
      when: modeOnly,
    });
    this.contributeProfiles([ROUTER_PROFILE, WORKER_PROFILE]);
  }
}

registerFeature(SuperAgentFeature);
