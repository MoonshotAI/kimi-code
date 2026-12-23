import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useSessionAdmin } from '../../../src/renderer/client/composables/useSessionAdmin';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

let stop: (() => void) | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
});

afterEach(() => {
  stop?.();
  stop = undefined;
  sessionShellStore().mainView = 'chat';
  resetClientApi();
});

describe('useSessionAdmin', () => {
  it('returns one shared instance', () => {
    expect(useSessionAdmin()).toBe(useSessionAdmin());
  });

  it('seeds the session list the first time the session manager opens', async () => {
    const { state, observeSessionAdminSeeding } = useSessionAdmin();
    stop = observeSessionAdminSeeding();
    expect(state.seeded).toBe(false);

    sessionShellStore().mainView = 'sessionAdmin';
    await nextTick();

    expect(state.seeded).toBe(true);
  });
});
