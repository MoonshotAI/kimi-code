import {
  BTW_AGENT_LABEL,
  Error2,
  ErrorCodes,
  IAgentLifecycleService,
  IFileSystemStorageService,
  ISessionContext,
  ISessionManager,
  ISessionMetadata,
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

import { AGENT_WIRE_RECORD_KEY } from '@moonshot-ai/agent-core-v2/wire/record';
import { ConversationWindow } from './conversationWindow';
import type { TurnPageStore } from './turnPageStore';
import { ensureMainAgent } from '../../transport/mainAgent';
import { mediaOf } from './conversationPage';
import { ConversationFeed } from './conversationFeed';
import type { ConversationFork } from './conversationFold';

export interface ConversationFeedCreated {
  readonly feed?: ConversationFeed;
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

  private readonly deletion?: IDisposable;

  constructor(private readonly core: Scope, private readonly pages?: TurnPageStore, private readonly keepWire = false) {
    const manager = core.accessor.get(ISessionManager);
    if (pages) this.deletion = manager.onWillDeleteSession?.(({ sessionId }) => {
      void pages.deleteSession(sessionId).catch(() => undefined);
    });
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

  get paged() {
    return !!this.pages;
  }

  async sealed(sessionId: string, agentId: string, signal?: AbortSignal) {
    if (!this.pages || agentId === MAIN_AGENT_ID || !/^[\w-][\w.-]*$/.test(agentId)) return;
    const session = await resumeSessionById(this.core.accessor, sessionId);
    signal?.throwIfAborted();
    if (!session) return;
    const agents = session.accessor.get(IAgentLifecycleService);
    if (agents.handleOf(agentId)) return;
    const metadata = await session.accessor.get(ISessionMetadata).read();
    if (!Object.hasOwn(metadata.agents ?? {}, agentId)) return;
    const scope = session.accessor.get(ISessionContext).scope(`agents/${agentId}`);
    const storage = session.accessor.get(IFileSystemStorageService);
    const revision = () => storage.revisionSync?.(scope, AGENT_WIRE_RECORD_KEY)?.revision;
    const file = revision();
    if (typeof file !== 'string') return;
    const current = () => !signal?.aborted && this.sessions.get(sessionId)?.session === session &&
      !agents.handleOf(agentId) && revision() === file;
    return ConversationWindow.sealed({ store: this.pages, sessionId }, agentId, file, forkOf(session, agentId), current);
  }

  async page(sessionId: string, agentId: string, before: number | undefined, limit: number, debugContext: boolean, signal: AbortSignal) {
    if (!debugContext && this.pages) {
      const sealed = await this.sealed(sessionId, agentId, signal).catch(() => undefined);
      const page = await sealed?.page(before, limit, {}, signal).catch(() => undefined);
      if (page && !page.turns.some(turn => turn.items.flatMap(mediaOf).length)) return page;
    }
    signal.throwIfAborted();
    const feed = await this.feed(sessionId, agentId);
    return feed.page(before, limit, { debugContext, signal });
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

  async mainSummary(sessionId: string) {
    const session = await resumeSessionById(this.core.accessor, sessionId);
    if (session === undefined) return undefined;
    const handle = await getOrRestoreAgent(session, MAIN_AGENT_ID);
    if (handle === undefined) return undefined;
    return (await this.attach(sessionId, this.watch(sessionId, session), handle).ready).summary();
  }

  onDidCreateFeed(listener: (created: ConversationFeedCreated) => void): IDisposable {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  dispose(): void {
    this.deletion?.dispose();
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
    const storage = this.pages && { store: this.pages, sessionId, keepWire: this.keepWire };
    const feed = new ConversationFeed(handle, forkOf(entry.session, handle.id), storage);
    entry.feeds.set(handle.id, { context, feed });
    feed.ready.catch(() => {
      if (entry.feeds.get(handle.id)?.feed === feed) entry.feeds.delete(handle.id);
    });
    for (const listener of this.listeners) listener({ sessionId, agentId: handle.id, feed });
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
