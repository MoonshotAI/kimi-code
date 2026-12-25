import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { AppMessage, AppSession, CreateProjectSessionInput } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainTranscript } from '../../../src/renderer/client/composables/useMainTranscript';
import { armProjectWelcomeReveal, resetProjectWelcomeReveals } from '../../../src/renderer/client/composables/useProjectWelcomeReveal';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const AT = '2026-01-01T00:00:00.000Z';
const SID = 'sess_welcome';
const OTHER = 'sess_other';
const WELCOME = 'Welcome to **Launch**. I am your Project Coordinator and ready to help you plan parallel work.';

function welcomeTurn(): ConversationTurn {
  return {
    turn_id: 'turn-welcome',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    steps: [],
    items: [
      {
        type: 'assistant_message',
        item_id: 'item-welcome',
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        text: WELCOME,
      },
    ],
  } as ConversationTurn;
}

function userBubble(promptId: string): AppMessage {
  return {
    id: `opt_${promptId}`,
    sessionId: SID,
    role: 'user',
    content: [{ type: 'text', text: 'Start with the plan' }],
    createdAt: AT,
    metadata: { 'kimiWeb.promptId': promptId },
  } as AppMessage;
}

function loadWelcome(sessionId = SID): void {
  const { mainConversations } = useConversations();
  mainConversations.activate(sessionId, 'main');
  mainConversations.handleFrame(sessionId, 'main', { type: 'turns', turns: [welcomeTurn()], has_more: false });
}

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({ matches: matches && query.includes('reduce'), media: query }),
  });
}

async function openSession(sessionId: string): Promise<void> {
  sessionsStore().setActiveSessionId(sessionId);
  await nextTick();
}

beforeEach(() => {
  vi.useFakeTimers();
  initClientApi(createFakeKimiWebApi({}));
  setConversationHooks({ connection: () => null });
});

afterEach(() => {
  resetProjectWelcomeReveals();
  useConversations().mainConversations.forget(SID);
  useConversations().mainConversations.forget(OTHER);
  promptStore().clearOptimisticMessages(SID);
  sessionsStore().setActiveSessionId(undefined);
  setConversationHooks(null);
  resetClientApi();
  resetKimiClientDeps();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('project welcome reveal', () => {
  it('plays the welcome once and then shows it complete', async () => {
    armProjectWelcomeReveal(SID);
    loadWelcome();
    await openSession(SID);
    const { turns, revealTurnId } = useMainTranscript();

    expect(revealTurnId.value).toBe(turns.value[0]!.id);
    expect(turns.value[0]!.text.length).toBeLessThan(WELCOME.length);
    expect(turns.value[0]!.blocks).toEqual([{ kind: 'text', text: turns.value[0]!.text, streaming: true }]);

    vi.advanceTimersByTime(400);
    const midway = turns.value[0]!.text;
    expect(midway.length).toBeGreaterThan(0);
    expect(midway.length).toBeLessThan(WELCOME.length);
    expect(WELCOME.startsWith(midway)).toBe(true);

    vi.advanceTimersByTime(5_000);
    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();

    await openSession(OTHER);
    await openSession(SID);
    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();
  });

  it('shows a reopened project welcome complete at once', async () => {
    loadWelcome();
    await openSession(SID);
    const { turns, revealTurnId } = useMainTranscript();

    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();
  });

  it('completes as soon as the user sends a message', async () => {
    armProjectWelcomeReveal(SID);
    loadWelcome();
    await openSession(SID);
    const { turns, revealTurnId } = useMainTranscript();
    vi.advanceTimersByTime(200);
    expect(turns.value[0]!.text.length).toBeLessThan(WELCOME.length);

    promptStore().setOptimisticMessages(SID, [userBubble('p1')]);
    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(turns.value.map((turn) => turn.role)).toEqual(['assistant', 'user']);
    expect(revealTurnId.value).toBeNull();

    await nextTick();
    promptStore().clearOptimisticMessages(SID);
    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();
  });

  it('completes when the user leaves midway', async () => {
    armProjectWelcomeReveal(SID);
    loadWelcome();
    await openSession(SID);
    const { turns, revealTurnId } = useMainTranscript();
    vi.advanceTimersByTime(200);
    expect(revealTurnId.value).not.toBeNull();

    await openSession(OTHER);
    await openSession(SID);
    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();
  });

  it('shows the welcome at once with reduced motion on', async () => {
    stubReducedMotion(true);
    armProjectWelcomeReveal(SID);
    loadWelcome();
    await openSession(SID);
    const { turns, revealTurnId } = useMainTranscript();

    expect(turns.value[0]!.text).toBe(WELCOME);
    expect(revealTurnId.value).toBeNull();
  });

  it('arms the reveal for a created project session and sends the current app locale', async () => {
    const calls: Array<CreateProjectSessionInput | undefined> = [];
    initClientApi(
      createFakeKimiWebApi({
        createProjectSession: async (_projectId, input) => {
          calls.push(input);
          return {
            project: { id: 'proj_1', name: 'Launch', description: '', files: [], createdAt: AT, updatedAt: AT },
            session: { id: SID } as AppSession,
          };
        },
      }),
    );
    let locale = 'zh';
    setKimiClientDeps({ t: (key) => key, locale: () => locale });

    await projectActions().createProjectSession('proj_1', { setAsPrimary: true });
    locale = 'en';
    await projectActions().createProjectSession('proj_1');
    await projectActions().createProjectSession('proj_1', { locale: 'zh-TW' });

    expect(calls.map((input) => input?.locale)).toEqual(['zh', 'en', 'zh-TW']);
    expect(calls[0]?.setAsPrimary).toBe(true);

    loadWelcome();
    await openSession(SID);
    expect(useMainTranscript().revealTurnId.value).not.toBeNull();
  });
});
