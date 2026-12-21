import {
  type IAgentScopeHandle
} from '#/_base/di/scope';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { Error2, ErrorCodes } from '#/errors';
import { ILogService } from '#/_base/log/log';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAgentLoopService } from '#/agent/loop/loop';

import { IRestGateway, IWSGateway, type PromptSubmissionAck } from './gateway';

export class RestGateway implements IRestGateway {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ISessionManager private readonly sessions: ISessionManager,
    @ILogService private readonly log: ILogService,
  ) { }

  private agent(sessionId: string, agentId: string): IAgentScopeHandle {
    const session = this.liveSession(sessionId);
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `unknown session '${sessionId}'`, {
        details: { sessionId },
      });
    }
    const agents = session.accessor.get(IAgentLifecycleService);
    const agent = agents.handleOf(agentId);
    if (agent === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `unknown agent '${agentId}'`, {
        details: { agentId, sessionId },
      });
    }
    return agent;
  }

  private liveSession(sessionId: string) {
    return this.sessions.get(sessionId);
  }

  async prompt(
    sessionId: string,
    agentId: string,
    input: string,
  ): Promise<PromptSubmissionAck> {
    const session = this.liveSession(sessionId);
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `unknown session '${sessionId}'`, {
        details: { sessionId },
      });
    }
    const agent = await getOrRestoreAgent(session, agentId);
    if (agent === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `unknown agent '${agentId}'`, {
        details: { agentId, sessionId },
      });
    }
    const loop = agent.accessor.get(IAgentLoopService);
    const { id, acceptedAs } = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: input }],
      attributes: { origin: { kind: 'user' } },
    });
    return { promptId: id, submitted: true, acceptedAs, steered: acceptedAs === 'steer' };
  }
  cancel(sessionId: string, agentId: string, reason?: string): Promise<void> {
    this.agent(sessionId, agentId).accessor.get(IAgentLoopService).cancel(undefined, reason);
    return Promise.resolve();
  }
  getStatus(sessionId: string): Promise<unknown> {
    return Promise.resolve(this.liveSession(sessionId) !== undefined);
  }

  async flushLogs(sessionId: string): Promise<void> {
    const session = this.liveSession(sessionId);
    if (session === undefined) return;
    await session.accessor.get(ILogService).flush();
  }

  flushGlobalLogs(): Promise<void> {
    return this.log.flush();
  }
}

export class WSGateway implements IWSGateway {
  declare readonly _serviceBrand: undefined;
  private readonly connections = new Set<string>();

  connect(connectionId: string): void {
    this.connections.add(connectionId);
  }
  broadcast(_sessionId: string, _event: unknown): void {
  }
}
