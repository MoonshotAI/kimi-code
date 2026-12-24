import { afterEach, describe, expect, it } from 'vitest';

import { usePromptPipeline } from '../../../src/renderer/client/composables/usePromptPipeline';
import { modelSwitchConfirmStore } from '../../../src/renderer/client/stores/modelSwitchConfirm';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const SID = 's1';

afterEach(() => {
  promptStore().setInFlight(SID, false);
  sessionsStore().setActiveSessionId(undefined);
});

describe('usePromptPipeline', () => {
  it('shares one pipeline whose backlog follows the open session activity and the model switch queue hold', () => {
    const { promptBacklog } = usePromptPipeline();
    expect(usePromptPipeline()).toBe(usePromptPipeline());
    expect(promptBacklog(SID)).toBe('clear');

    const release = modelSwitchConfirmStore().holdPromptQueue(SID);
    expect(promptBacklog(SID)).toBe('busy');
    release();
    expect(promptBacklog(SID)).toBe('clear');

    sessionsStore().setActiveSessionId(SID);
    promptStore().setInFlight(SID, true);
    expect(promptBacklog(SID)).toBe('busy');
  });
});
