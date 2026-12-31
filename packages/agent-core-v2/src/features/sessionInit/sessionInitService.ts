import { Disposable } from '#/_base/di/lifecycle';
import { newMessageId } from '#/agent/contextMemory/messageId';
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

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {
    super();
  }

  generateAgentsMd(): Promise<void> {
    const main = this.agentLifecycle.handleOf(MAIN_AGENT_ID);
    if (main === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, 'Main agent was not found');
    }
    const loop = main.accessor.get(IAgentLoopService);
    if (loop.data().modelAlias === undefined) {
      throw new Error2(ErrorCodes.SESSION_INIT_FAILED, 'Main agent has no model bound');
    }
    return loop.submit({
      role: 'user',
      content: [{ type: 'text', text: DEFAULT_INIT_PROMPT }],
      attributes: { promptId: newMessageId() },
    }).then(() => undefined);
  }
}
