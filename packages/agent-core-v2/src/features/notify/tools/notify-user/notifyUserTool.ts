import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  okTextToolReturn,
  syntheticToolFailure,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IFlagService } from '#/app/flag/flag';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { toInputJsonSchema } from '#/tool/input-schema';
import { ToolAccesses } from '#/tool/toolContract';
import { notifyUserAvailable } from '../../notifyUserAvailability';
import { notifyStreakBefore } from '../../notifyUserNudge';

import {
  INotifyUserTool,
  NOTIFY_USER_TOOL_NAME,
  NotifyUserInputSchema,
  type NotifyUserInput,
} from './notify-user';
import DESCRIPTION from './notify-user.md?raw';

export const NOTIFY_USER_DELIVERED_OUTPUT = 'Update shown to the user.';
export const NOTIFY_USER_EMPTY_TITLE = 'title must not be empty.';
export const NOTIFY_USER_MULTILINE_TITLE = 'title must be a single line.';
export const NOTIFY_USER_INVALID_TITLE = 'title must be a string.';
export const NOTIFY_USER_EMPTY_MESSAGE = 'message must not be empty.';
export const NOTIFY_USER_SUPPRESSED_OUTPUT = 'Notifications are disabled; the update was not displayed.';

export class NotifyUserTool implements INotifyUserTool {
  declare readonly _serviceBrand: undefined;
  readonly name = NOTIFY_USER_TOOL_NAME;
  readonly description: string = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(NotifyUserInputSchema);

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IAgentLoopService private readonly context: IAgentLoopService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {}

  prepare({ args }: ToolPrepareContext<NotifyUserInput>): ToolPreparation<AgentToolPrepared> {
    const prepared: AgentToolPrepared = { approvalRule: this.name };
    if (args.title !== undefined) {
      if (typeof args.title !== 'string') {
        return syntheticToolFailure(NOTIFY_USER_INVALID_TITLE, prepared);
      }
      if (args.title.trim().length === 0) {
        return syntheticToolFailure(NOTIFY_USER_EMPTY_TITLE, prepared);
      }
      if (/[\r\n]/.test(args.title)) {
        return syntheticToolFailure(NOTIFY_USER_MULTILINE_TITLE, prepared);
      }
    }
    if (args.message.trim().length === 0) {
      return syntheticToolFailure(NOTIFY_USER_EMPTY_MESSAGE, prepared);
    }
    return {
      type: 'execute',
      prepared: {
        description: 'Notifying the user',
        accesses: ToolAccesses.none(),
        approvalRule: this.name,
      },
    };
  }

  execute(
    ctx: ToolExecuteContext<NotifyUserInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): ToolReturn {
    const { args, call, context } = ctx;
    const displayed = notifyUserAvailable(this.flags, this.bootstrap);
    const streak = notifyStreakBefore(this.context.messages(), call.id);
    this.telemetry.track2('notify_user_sent', {
      turn_id: context.turnId,
      rounds_since_notify: streak.rounds,
      after_nudge: streak.nudges > 0,
      title_chars: args.title?.length ?? 0,
      message_chars: args.message.length,
      displayed,
    });
    return okTextToolReturn(ctx, displayed ? NOTIFY_USER_DELIVERED_OUTPUT : NOTIFY_USER_SUPPRESSED_OUTPUT);
  }
}
