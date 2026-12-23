import type { ConversationFrame } from '@moonshot-ai/app-core/conversation';

export type PluginConversationFrameListener = (
  sessionId: string,
  agentId: string,
  frame: ConversationFrame,
) => void;

const listeners = new Set<PluginConversationFrameListener>();

export function onPluginConversationFrame(listener: PluginConversationFrameListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyPluginConversationFrame(
  sessionId: string,
  agentId: string,
  frame: ConversationFrame,
): void {
  if (listeners.size === 0) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener(sessionId, agentId, frame);
    } catch {}
  }
}
