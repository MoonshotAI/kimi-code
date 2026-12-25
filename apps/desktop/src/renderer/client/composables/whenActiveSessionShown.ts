import { sessionsStore } from '../stores/sessions';
import { useMainConversation } from './useMainConversation';

const CONVERSATION_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 1_000;

function afterIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(resolve, 0);
  });
}

export async function whenActiveSessionShown(): Promise<void> {
  const sessionId = sessionsStore().activeSessionId;
  if (sessionId !== undefined) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      useMainConversation().whenMainConversationLoaded(sessionId),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CONVERSATION_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
  await afterIdle();
}
