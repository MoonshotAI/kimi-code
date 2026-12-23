import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { newMessageId } from '#/agent/contextMemory/messageId';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ErrorCodes, Error2 } from '#/errors';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';

import { ISessionInitService } from './sessionInit';
import { DEFAULT_INIT_PROMPT } from './profile/init';

export class SessionInitService extends Disposable implements ISessionInitService {
  declare readonly _serviceBrand: undefined;

  private watchedMainId: string | undefined;
  private readonly pendingPromptIds = new Set<string>();
  private readonly initTurns = new Set<number>();
  private refreshBeforeNextTurn = false;

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {
    super();
  }

  generateAgentsMd(): void {
    const main = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, 'Main agent was not found');
    }
    const loop = main.accessor.get(IAgentLoopService);
    if (loop.data().modelAlias === undefined) {
      throw new Error2(ErrorCodes.SESSION_INIT_FAILED, 'Main agent has no model bound');
    }
    this.watchMain(main);
    const promptId = newMessageId();
    this.pendingPromptIds.add(promptId);
    try {
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: DEFAULT_INIT_PROMPT }],
        attributes: { promptId },
      });
    } catch (error) {
      this.pendingPromptIds.delete(promptId);
      throw error;
    }
  }

  private watchMain(main: IAgentScopeHandle): void {
    if (this.watchedMainId === main.id) return;
    this.watchedMainId = main.id;
    this.pendingPromptIds.clear();
    this.initTurns.clear();
    this._register(
      main.accessor.get(IEventBus).subscribe(CoreLoopEvent, (envelope) => {
        const event = envelope.event;
        if (event.type === 'turn.started') {
          const startedIds = event.promptId === undefined ? event.promptIds : [event.promptId, ...event.promptIds];
          let tracked = false;
          for (const id of startedIds) {
            if (this.pendingPromptIds.delete(id)) tracked = true;
          }
          if (tracked) this.initTurns.add(event.turnId);
          return;
        }
        if (event.type === 'prompt.canceled') {
          this.pendingPromptIds.delete(event.promptId);
          return;
        }
        if (event.type === 'turn.ended' && this.initTurns.delete(event.turnId)) {
          this.refreshBeforeNextTurn = true;
        }
      }),
    );
    this._register(
      main.accessor.get(IAgentLoopService).addLoopHook({
        id: 'session-init-agents-md-refresh',
        point: 'turn.starting',
        hook: async () => {
          if (!this.refreshBeforeNextTurn) return undefined;
          this.refreshBeforeNextTurn = false;
          await main.accessor.get(IAgentChangeNotifierService).notifyAgentsMdChanges();
          return undefined;
        },
      }),
    );
  }
}
