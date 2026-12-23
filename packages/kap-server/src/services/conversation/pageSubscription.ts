import type { IDisposable } from '@moonshot-ai/agent-core-v2';

import type { ConversationFeed, FeedEvent } from './conversationFeed';
import type { DebugConversationTurnsPage, ModelContextSnapshot } from './modelContext';

export class PageChanged extends Error {
  constructor() {
    super('Conversation page changed');
  }
}

interface Snapshot {
  readonly throughSeq: number;
  readonly page: DebugConversationTurnsPage;
  readonly context?: ModelContextSnapshot;
}

export type PageFrame = FeedEvent | ({ type: 'turns' } & DebugConversationTurnsPage);

export function subscribePage(
  read: (signal: AbortSignal) => Promise<Snapshot>,
  send: (frame: PageFrame) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const pending: { event: FeedEvent; seq?: number }[] = [];
  let buffering = true;
  let through = -1;
  function dispose() {
    controller.abort();
    pending.length = 0;
  }
  function push(event: FeedEvent, seq?: number) {
    if (signal.aborted || (seq !== undefined && seq <= through)) return;
    if (buffering) pending.push({ event, seq });
    else send(event);
  }
  async function start() {
    try {
      const snapshot = await read(signal).catch((error: unknown) => {
        if (signal.aborted || !(error instanceof PageChanged)) throw error;
        return read(signal);
      });
      if (signal.aborted) return;
      through = snapshot.throughSeq;
      send({ type: 'turns', ...snapshot.page });
      const context = snapshot.context;
      if (!signal.aborted && context && (context.system_prompt !== undefined || context.tools !== undefined)) {
        send({ type: 'model_context.snapshot', ...context });
      }
      for (const { event, seq } of pending) {
        if (!signal.aborted && (seq === undefined || seq > through)) send(event);
      }
      buffering = false;
      pending.length = 0;
    } catch (error) {
      if (signal.aborted) return;
      dispose();
      throw error;
    }
  }
  return { push, dispose, ready: start() };
}

interface Revision {
  readonly generation: string;
  readonly branch: string;
  readonly throughSeq: number;
}

interface SealedSubscription {
  readonly debug: boolean;
  readonly limit: number;
  acquire(signal: AbortSignal): Promise<{
    reader: Omit<Revision, 'throughSeq'> & { readonly debug: boolean; firstPage(limit: number, signal: AbortSignal): Promise<Snapshot> };
    dispose(): void;
  }>;
  onLive(attach: (feed: ConversationFeed, revision: Revision) => void): IDisposable;
  invalidate(): void;
  send: Parameters<typeof subscribePage>[1];
}

export function subscribeSealed(options: SealedSubscription) {
  let revision: Revision | undefined;
  function matches(next: Revision) {
    revision ??= next;
    return revision.generation === next.generation && revision.branch === next.branch && revision.throughSeq === next.throughSeq;
  }
  let live: IDisposable | undefined;
  let watcher: IDisposable | undefined;
  let closed = false;
  const page = subscribePage(async signal => {
    await Promise.resolve();
    signal.throwIfAborted();
    const lease = await options.acquire(signal);
    try {
      signal.throwIfAborted();
      if (lease.reader.debug !== options.debug) throw new Error('Mismatched debug view');
      const snapshot = await lease.reader.firstPage(options.limit, signal);
      signal.throwIfAborted();
      const { generation, branch } = lease.reader;
      if (!matches({ generation, branch, throughSeq: snapshot.throughSeq })) {
        dispose();
        options.invalidate();
      }
      return snapshot;
    } finally {
      lease.dispose();
    }
  }, options.send);
  function dispose() {
    if (closed) return;
    closed = true;
    page.dispose();
    watcher?.dispose();
    live?.dispose();
  }
  const ready = page.ready.catch((error: unknown) => {
    dispose();
    throw error;
  });
  try {
    watcher = options.onLive((feed, restored) => {
      if (closed) return;
      if (live || !matches(restored)) {
        dispose();
        options.invalidate();
        return;
      }
      live = options.debug ? feed.subscribeWithModelContext(page.push) : feed.subscribe(page.push);
    });
    if (closed) watcher.dispose();
  } catch (error) {
    dispose();
    throw error;
  }
  return { dispose, ready };
}
