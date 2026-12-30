import { Disposable } from '#/_base/di/lifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { createUserMessage } from '@moonshot-ai/core/llm/message';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentInterruptionReminderService } from './interruptionReminder';
import { InterruptionCancellationRequested, InterruptionReminderRecorded, INTERRUPTION_REMINDER_VARIANT, interruptionReminderKey } from './interruptionReminderOps';

const INTERRUPTION_REMINDER = [
  'The previous turn was interrupted by the user before completion;',
  'any partial output shown above is incomplete.',
  "The user's next message continues the conversation.",
].join(' ');

export class AgentInterruptionReminderService
  extends Disposable
  implements IAgentInterruptionReminderService
{
  declare readonly _serviceBrand: undefined;

  private readonly appendedTurns = new Set<number>();

  constructor(
    @IAgentLoopService private readonly context: IAgentLoopService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentStateService states: IAgentStateService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {
    super();
    states.contributeState(interruptionReminderKey);
    this._register(this.context.onWillCancelActiveTurn((event) => {
      if (event.reason !== 'user_cancelled') return;
      this.notifyUserCancellation(userCancellationReason(), event.turnId);
    }));
  }

  notifyUserCancellation(reason: unknown, turnId = this.context.snapshot().activeTurnId): void {
    if (!isUserCancellation(reason)) return;
    if (turnId === undefined || this.appendedTurns.has(turnId)) return;
    this.appendedTurns.add(turnId);
    const ownerPromptId = this.context.snapshot().activePromptId;
    const agentId = this.scopeContext.agentId;
    void this.dispatcher.dispatch(new InterruptionCancellationRequested({
      agentId,
      turnId,
      ownerPromptId,
    }));
    void this.dispatcher.dispatch(new InterruptionReminderRecorded({ agentId, turnId }));
    this.context.remind(createUserMessage(wrapSystemReminder(INTERRUPTION_REMINDER), {
      origin: {
        kind: 'injection',
        variant: INTERRUPTION_REMINDER_VARIANT,
        ...(ownerPromptId === undefined ? {} : { ownerPromptId }),
      } as PromptOrigin,
    }));
  }
}

