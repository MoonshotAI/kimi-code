import {
  BTW_AGENT_LABEL,
  Error2,
  ErrorCodes,
  IAgentLifecycleService,
  IBootstrapService,
  IFlagService,
  ISessionManager,
  ISessionStateService,
  MAIN_AGENT_ID,
  agentContextOf,
  getOrRestoreAgent,
  resumeSessionById,
  sessionMetadataDataKey,
  type AgentContext,
  type IAgentScopeHandle,
  type IDisposable,
  type ISessionScopeHandle,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  acquireAgent,
  agentAccessOf,
  enableAgentAccess,
  type AgentLease,
} from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentAccess';

import type { ConversationTurn } from '../../protocol/conversation';
import { ensureMainAgent } from '../../transport/mainAgent';
import { ConversationFeed } from './conversationFeed';
import type { ConversationFork } from './conversationFold';

export interface ConversationFeedCreated {
  readonly sessionId: string;
  readonly agentId: string;
}

interface SessionFeeds {
  readonly session: ISessionScopeHandle;
  readonly feeds: Map<string, { readonly context: AgentContext; readonly feed: ConversationFeed }>;
  readonly watches: IDisposable[];
}

export class ConversationService implements IDisposable {
  private readonly sessions = new Map<string, SessionFeeds>();
  private readonly listeners = new Set<(created: ConversationFeedCreated) => void>();
  private readonly creations: IDisposable | undefined;

  constructor(private readonly core: Scope) {
    const host = core.accessor.get(IBootstrapService);
    if (host.clientIdentity.platform === 'kimi_code_cli' && host.args.surface === 'web' &&
      core.accessor.get(IFlagService).enabled('rc_scope_budget')) {
      enableAgentAccess(host);
    }
    const manager = core.accessor.get(ISessionManager);
    this.creations = manager.onWillCreateSession?.((event) => {
      let created: ISessionScopeHandle | undefined;
      event.onDidCreateScope((session) => {
        created = session;
        this.watch(event.sessionId, session);
      });
      event.onSessionDispose(() => {
        if (created !== undefined) this.drop(event.sessionId, created);
      });
    });
    for (const session of manager.list()) this.watch(session.id, session);
  }

  async acquireFeed(
    sessionId: string,
    agentId: string,
    purpose: 'read' | 'subscribe' | 'run',
    signal?: AbortSignal,
  ): Promise<{ feed: ConversationFeed; lease: AgentLease }> {
    const session = await resumeSessionById(this.core.accessor, sessionId);
    if (!session) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session not found: ${sessionId}`);
    signal?.throwIfAborted();
    const entry = this.watch(sessionId, session);
    const lease = await acquireAgent(session, agentId, purpose, signal);
    if (!lease) throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `agent not found: ${agentId}`);
    try {
      signal?.throwIfAborted();
      if (this.sessions.get(sessionId) !== entry) throw new Error('Session closed while acquiring feed');
      const feed = await this.attach(sessionId, entry, lease.handle).ready;
      signal?.throwIfAborted();
      if (entry.feeds.get(agentId)?.feed !== feed || this.sessions.get(sessionId) !== entry) {
        throw new Error('Conversation closed while loading');
      }
      return { feed, lease };
    } catch (error) {
      lease.dispose();
      throw error;
    }
  }

  async feed(sessionId: string, agentId: string): Promise<ConversationFeed> {
    const session = await resumeSessionById(this.core.accessor, sessionId);
    if (session === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session not found: ${sessionId}`);
    }
    const handle = agentId === MAIN_AGENT_ID
      ? await ensureMainAgent(session)
      : await getOrRestoreAgent(session, agentId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `agent not found: ${agentId}`);
    }
    return this.attach(sessionId, this.watch(sessionId, session), handle).ready;
  }

  async mainTurns(sessionId: string): Promise<readonly ConversationTurn[] | undefined> {
    const session = await resumeSessionById(this.core.accessor, sessionId);
    if (session === undefined) return undefined;
    const request = agentAccessOf(session.accessor.get(IAgentLifecycleService))?.reserve(MAIN_AGENT_ID, 'read');
    try {
      const handle = await getOrRestoreAgent(session, MAIN_AGENT_ID);
      if (handle === undefined) return undefined;
      return (await this.attach(sessionId, this.watch(sessionId, session), handle).ready).turns();
    } finally {
      request?.dispose();
    }
  }

  onDidCreateFeed(listener: (created: ConversationFeedCreated) => void): IDisposable {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  dispose(): void {
    this.creations?.dispose();
    for (const [sessionId, entry] of this.sessions) this.drop(sessionId, entry.session);
    this.listeners.clear();
  }

  private watch(sessionId: string, session: ISessionScopeHandle): SessionFeeds {
    const existing = this.sessions.get(sessionId);
    if (existing?.session === session) return existing;
    if (existing !== undefined) this.drop(sessionId, existing.session);
    const agents = session.accessor.get(IAgentLifecycleService);
    const entry: SessionFeeds = { session, feeds: new Map(), watches: [] };
    this.sessions.set(sessionId, entry);
    entry.watches.push(
      agents.onDidCreateScope(({ handle }) => {
        this.attach(sessionId, entry, handle);
      }),
      agents.onDidClose((agent) => {
        const closed = entry.feeds.get(agent.agentId);
        if (closed?.context !== agent) return;
        entry.feeds.delete(agent.agentId);
        closed.feed.dispose();
      }),
    );
    for (const agent of agents.list()) {
      const handle = agents.handleOf(agent.agentId);
      if (handle !== undefined) this.attach(sessionId, entry, handle);
    }
    return entry;
  }

  private attach(sessionId: string, entry: SessionFeeds, handle: IAgentScopeHandle): ConversationFeed {
    const context = agentContextOf(handle);
    const previous = entry.feeds.get(handle.id);
    if (previous?.context === context) return previous.feed;
    previous?.feed.dispose();
    const feed = new ConversationFeed(handle, forkOf(entry.session, handle.id));
    entry.feeds.set(handle.id, { context, feed });
    feed.ready.catch(() => {
      if (entry.feeds.get(handle.id)?.feed === feed) entry.feeds.delete(handle.id);
    });
    for (const listener of this.listeners) listener({ sessionId, agentId: handle.id });
    return feed;
  }

  private drop(sessionId: string, session: ISessionScopeHandle): void {
    const entry = this.sessions.get(sessionId);
    if (entry?.session !== session) return;
    this.sessions.delete(sessionId);
    for (const watch of entry.watches) watch.dispose();
    for (const { feed } of entry.feeds.values()) feed.dispose();
  }
}

function forkOf(session: ISessionScopeHandle, agentId: string): ConversationFork | undefined {
  const states = session.accessor.get(ISessionStateService);
  const agent = states.has(sessionMetadataDataKey) ? states.get(sessionMetadataDataKey)?.agents?.[agentId] : undefined;
  if (agent?.forkedFrom === undefined) return undefined;
  return { forkedFrom: agent.forkedFrom, source: agent.labels?.[BTW_AGENT_LABEL] === 'true' ? 'btw' : 'fork' };
}
