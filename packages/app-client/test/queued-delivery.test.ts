import { computed } from 'vue';
import { expect, test, vi } from 'vitest';

import { DaemonApiError, type PromptSubmission } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { usePromptPipeline } from '../src/client/usePromptPipeline';
import { promptStore } from '../src/stores/prompt';
import { sessionsStore } from '../src/stores/sessions';
import { warningsStore } from '../src/stores/warnings';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { appSession } from '../src/testing/worktreeFixtures';

test('a local queue flush keeps the submission ID and parks an uncertain item until the user intervenes', async () => {
  const sid = 'pending';
  const sent: PromptSubmission[] = [];
  initClientApi(createFakeKimiWebApi({
    submitPrompt: async (_sid, input) => {
      sent.push(input);
      throw new DaemonApiError({
        code: 50001,
        msg: 'Unable to submit',
        requestId: String(sent.length),
        details: sent.length === 1 ? undefined : { reason: 'prompt_outcome_unknown' },
      });
    },
  }));
  sessionsStore().setSessions([appSession({ id: sid })]);
  sessionsStore().setActiveSessionId(sid);
  const pipeline = usePromptPipeline({} as never, {
    activity: computed(() => 'idle' as const),
    nextOptimisticMsgId: () => 'temporary',
    whenSessionProfileSettled: async () => true,
  } as never);
  try {
    pipeline.enqueue(pipeline.createPromptEnvelope({ text: 'Keep this draft.' }), 'Original input');
    const queue = () => promptStore().queuedBySession[sid] ?? [];
    const localId = queue()[0]!.id;
    for (const attempt of [1, 2]) {
      pipeline.flushQueueHead(sid);
      await vi.waitFor(() => {
        expect(sent).toHaveLength(attempt);
        expect(queue()).toMatchObject([{ id: localId, text: 'Keep this draft.', editText: 'Original input' }]);
      });
    }
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]?.promptId).toBeTruthy();
    expect(warningsStore().warnings.at(-1)?.message).toBe('warnings.promptOutcomeUnknown');
    pipeline.resumeQueueIfIdle(sid);
    expect(queue()).toHaveLength(1);
    expect(sent).toHaveLength(2);
    expect(await pipeline.unqueue(localId!)).toBe(true);
    expect(queue()).toEqual([]);
    expect(sent).toHaveLength(2);
  } finally {
    promptStore().forgetPromptState(sid);
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    warningsStore().resetWarnings();
    resetClientApi();
  }
});
