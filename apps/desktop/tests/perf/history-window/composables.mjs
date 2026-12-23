import { ref } from 'vue';
import * as real from '../../../src/renderer/client/composables/index';
import { active, hasMore, loadOlderMessages, loadingMore, sessionId, status, turns } from './client.mjs';
export * from '../../../src/renderer/client/composables/index';

const activity = { turnActive: active };
const views = { hasMoreMessages: hasMore, loadingMoreMessages: loadingMore, loadOlderMessages };
const conversationStatus = { status: ref(status) };

export const useActiveSession = () => ({ ...real.useActiveSession(), activeSessionId: sessionId });
export const useMainTranscript = () => ({ ...real.useMainTranscript(), turns });
export const useConversationViews = () => ({ ...real.useConversationViews(), ...views });
export const useSessionActivity = () => ({ ...real.useSessionActivity(), ...activity });
export const useConversationStatus = () => ({ ...real.useConversationStatus(), ...conversationStatus });
export const useWorkspaceFiles = () => ({
  ...real.useWorkspaceFiles(),
  resolveImageUrl: src => (globalThis.__resolveImageUrl ? globalThis.__resolveImageUrl(src) : Promise.resolve(src)),
});
