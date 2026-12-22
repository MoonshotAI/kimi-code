import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationTurnHeader } from '@moonshot-ai/app-core/conversation';
import { initClientApi, resetClientApi } from '../src/client/api';
import { usePromptPrediction } from '../src/composables/usePromptPrediction';
import { configStore } from '../src/stores/config';
import { modeStore } from '../src/stores/mode';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

const SID = 's1';
const predictNextPrompt = vi.fn(async () => 'next step');

function completedTurn(ordinal: number): ConversationTurnHeader {
  return {
    turn_id: `t${ordinal}`,
    ordinal,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: new Date(Date.now() - 1000).toISOString(),
    ended_at: new Date().toISOString(),
    steps: [],
  };
}

let stopObserving: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
  initClientApi(createFakeKimiWebApi({ predictNextPrompt }));
  configStore().experimentalFlags = { prompt_prediction: true };
  sessionsStore().setActiveSessionId(SID);
});

afterEach(() => {
  stopObserving?.();
  stopObserving = undefined;
  const { handlePredictionTurnsRemoved } = usePromptPrediction();
  handlePredictionTurnsRemoved(SID, ['t0']);
  modeStore().setPlanMode(false);
  configStore().experimentalFlags = {};
  sessionsStore().setActiveSessionId(undefined);
  resetClientApi();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('usePromptPrediction', () => {
  it('returns one shared instance', () => {
    expect(usePromptPrediction()).toBe(usePromptPrediction());
  });

  it('predicts the next prompt after a completed turn in the open chat and hides it in plan mode', async () => {
    const { promptPrediction, promptPredictionHasTurn, reducePredictionTurnEnded, observePromptPrediction } = usePromptPrediction();
    stopObserving = observePromptPrediction();

    reducePredictionTurnEnded(SID, completedTurn(0));

    await vi.waitFor(() => expect(promptPrediction.value?.text).toBe('next step'));
    expect(predictNextPrompt).toHaveBeenCalledWith(SID, { predictionId: expect.any(String), expectedTurnId: 0 });
    expect(promptPredictionHasTurn.value).toBe(true);

    modeStore().setPlanMode(true);
    expect(promptPrediction.value).toBeNull();
  });
});
