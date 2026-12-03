import {
  BTW_AGENT_LABEL,
  Error2,
  ErrorCodes,
  IAgentLifecycleService,
  ISessionManager,
  ISessionStateService,
  MAIN_AGENT_ID,
  agentContextOf,
  getLiveSessionById,
  getOrRestoreAgent,
  resumeSessionById,
  sessionMetadataDataKey,
  type AgentContext,
  type IAgentScopeHandle,
  type IDisposable,
  type ISessionScopeHandle,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import type { ConversationTurn } from '../../protocol/conversation';
import { ensureMainAgent } from '../../transport/mainAgent';
import { ConversationFeed } from './conversationFeed';
import type { ConversationFork } from './conversationFold';
import {
  ExternalSessionWatcher,
  isSessionOccupiedError2,
  type ConversationFeedLike,
} from './externalSessionWatcher';

const externalWatchersByCore = new WeakMap<Scope, ExternalSessionWatcher>();

export function externalWatcherForCore(core: Scope): ExternalSessionWatcher | undefined {
  return externalWatchersByCore.get(core);
}

export interface ConversationFeedCreated {
  readonly sessionId: string;
  readonly agentId: string;
}

interface SessionFeeds {
  session: ISessionScopeHandle;
  readonly feeds: Map<string, { readonly context: AgentContext; readonly feed: ConversationFeed }>;
  readonly watches: IDisposable[];
}

export class ConversationService implements IDisposable {
  readonly external: ExternalSessionWatcher;
  private readonly sessions = new Map<string, SessionFeeds>();
  private readonly listeners = new Set<(created: ConversationFeedCreated) => void>();
  private readonly creations: IDisposable | undefined;

  constructor(private readonly core: Scope, homeDir?: string) {
    this.external = new ExternalSessionWatcher(core, homeDir);
    externalWatchersByCore.set(core, this.external);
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

  async feed(sessionId: string, agentId: string): Promise<ConversationFeedLike> {
    if (getLiveSessionById(this.core.accessor, sessionId) === undefined) {
      const externalFeed = await this.external.openFeed(sessionId, agentId);
      if (externalFeed !== undefined) return externalFeed;
    }
    let session: ISessionScopeHandle | undefined;
    try {
      session = await resumeSessionById(this.core.accessor, sessionId);
    } catch (error) {
      if (isSessionOccupiedError2(error)) {
        const externalFeed = await this.external.openFeed(sessionId, agentId);
        if (externalFeed !== undefined) return externalFeed;
      }
      throw error;
    }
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
    const handle = await ensureMainAgent(session);
    if (handle === undefined) return undefined;
    return (await this.attach(sessionId, this.watch(sessionId, session), handle).ready).turns();
  }

  onDidCreateFeed(listener: (created: ConversationFeedCreated) => void): IDisposable {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  dispose(): void {
    this.creations?.dispose();
    this.external.dispose();
    if (externalWatchersByCore.get(this.core) === this.external) {
      externalWatchersByCore.delete(this.core);
    }
    for (const [sessionId, entry] of this.sessions) this.drop(sessionId, entry.session);
    this.listeners.clear();
  }

  private watch(sessionId: string, session: ISessionScopeHandle): SessionFeeds {
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) {
      for (const watch of existing.watches) watch.dispose();
      existing.watches.length = 0;
      existing.session = session;
      for (const agentId of existing.feeds.keys()) {
        if (session.accessor.get(IAgentLifecycleService).handleOf(agentId) === undefined) {
          existing.feeds.get(agentId)!.feed.dispose();
          existing.feeds.delete(agentId);
        }
      }
    }
    const entry: SessionFeeds =
      existing ?? { session, feeds: new Map(), watches: [] };
    this.sessions.set(sessionId, entry);
    const agents = session.accessor.get(IAgentLifecycleService);
    entry.watches.push(
      agents.onDidCreateScope?.(({ handle }) => {
        this.attach(sessionId, entry, handle);
      }) ?? { dispose: () => {} },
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
  try {
    const states = session.accessor.get(ISessionStateService);
    const agent = states.has(sessionMetadataDataKey)
      ? states.get(sessionMetadataDataKey)?.agents?.[agentId]
      : undefined;
    if (agent?.forkedFrom === undefined) return undefined;
    return { forkedFrom: agent.forkedFrom, source: agent.labels?.[BTW_AGENT_LABEL] === 'true' ? 'btw' : 'fork' };
  } catch {
    return undefined;
  }
}
