import type { IDisposable } from '#/_base/di/lifecycle';
import { Error2 } from '#/errors';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { kapErrorFromEngineError } from '../errors/engineErrors';
import { isKapError } from '../errors/kapError';
import type { ConversationMessage } from '../protocol/conversation';
import { ErrorCode } from '../protocol/error-codes';
import type { ConversationEvent, ConversationFeed } from './conversationFeed';
import type { ConversationService } from './conversationService';

export const CONVERSATION_SUBSCRIPTION_PAGE_TURNS = 10;

export interface ConversationSubscriptionTarget {
  readonly sessionId: string;
  readonly agentId?: string;
  readonly pageTurns?: number;
}

export interface ConversationSubscription extends IDisposable {
  readonly ready: Promise<void>;
}

export type ConversationMessageListener = (message: ConversationMessage) => void;

export function subscribeConversation(
  conversations: ConversationService,
  target: ConversationSubscriptionTarget,
  send: ConversationMessageListener,
): ConversationSubscription {
  const { sessionId } = target;
  const agentId = target.agentId ?? MAIN_AGENT_ID;
  const pageTurns = target.pageTurns ?? CONVERSATION_SUBSCRIPTION_PAGE_TURNS;
  let disposed = false;
  let generation = 0;
  let attached: { readonly feed: ConversationFeed; readonly listener: IDisposable } | undefined;

  const framed = (event: ConversationEvent): ConversationMessage =>
    ({
      ...event,
      session_id: sessionId,
      agent_id: agentId,
      event_created_at: new Date().toISOString(),
    }) as ConversationMessage;

  const detach = (): void => {
    attached?.listener.dispose();
    attached = undefined;
  };

  const sync = async (): Promise<void> => {
    const current = ++generation;
    const stale = (): boolean => disposed || generation !== current;
    let feed: ConversationFeed;
    try {
      feed = await conversations.feed(sessionId, agentId);
    } catch (error) {
      if (stale()) return;
      detach();
      const failure = conversationFailure(error);
      send({
        type: 'turns.failed',
        session_id: sessionId,
        agent_id: agentId,
        event_created_at: new Date().toISOString(),
        code: failure.code,
        msg: failure.message,
      });
      return;
    }
    if (stale() || attached?.feed === feed) return;
    detach();
    let pending: ConversationEvent[] | undefined = [];
    const listener = feed.subscribe((event) => {
      if (pending === undefined) send(framed(event));
      else pending.push(event);
    });
    attached = { feed, listener };
    const page = await feed.page(undefined, pageTurns);
    if (disposed || attached?.feed !== feed) return;
    const buffered = pending;
    pending = undefined;
    send({
      type: 'turns',
      session_id: sessionId,
      agent_id: agentId,
      event_created_at: new Date().toISOString(),
      ...page,
    });
    for (const event of buffered) send(framed(event));
  };

  const creations = conversations.onDidCreateFeed((created) => {
    if (created.sessionId === sessionId && created.agentId === agentId) void sync();
  });

  return {
    ready: sync(),
    dispose: () => {
      disposed = true;
      creations.dispose();
      detach();
    },
  };
}

function conversationFailure(error: unknown): { readonly code: number; readonly message: string } {
  if (isKapError(error)) return { code: error.code, message: error.message };
  if (error instanceof Error2) {
    return { code: kapErrorFromEngineError(error)?.code ?? ErrorCode.INTERNAL_ERROR, message: error.message };
  }
  return { code: ErrorCode.INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) };
}
