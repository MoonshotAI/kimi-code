import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { KimiEventHandlers, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useKimiConnection } from '../../../src/renderer/client/composables/useKimiConnection';
import { getEventConn, setEventConn } from '../../../src/renderer/client/stores/connection';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

let handlers: KimiEventHandlers | undefined;
const connectEvents = vi.fn<KimiWebApi['connectEvents']>();

beforeEach(() => {
  const fallback = createFakeKimiWebApi();
  connectEvents.mockImplementation((next) => {
    handlers = next;
    return fallback.connectEvents(next);
  });
  initClientApi(createFakeKimiWebApi({ connectEvents }));
});

afterEach(() => {
  const { unwatchTaskOutput } = useKimiConnection();
  unwatchTaskOutput('s1', 'main', 'task-1');
  setEventConn(null);
  handlers = undefined;
  resetClientApi();
  vi.clearAllMocks();
});

describe('useKimiConnection', () => {
  it('returns one shared instance', () => {
    expect(useKimiConnection()).toBe(useKimiConnection());
  });

  it('opens the event connection once and hands it to conversations', () => {
    const { connectEventsIfNeeded, conversationConnection } = useKimiConnection();

    connectEventsIfNeeded();
    const connection = conversationConnection();
    connectEventsIfNeeded();

    expect(connection).not.toBeNull();
    expect(connection).toBe(getEventConn());
    expect(connectEvents).toHaveBeenCalledTimes(1);
  });

  it('collects the output of a watched task from the connection', () => {
    const { watchTaskOutput, taskOutputOf } = useKimiConnection();

    watchTaskOutput('s1', 'main', 'task-1');
    expect(connectEvents).toHaveBeenCalledTimes(1);
    expect(taskOutputOf('s1', 'main', 'task-1')).toEqual({ status: 'loading' });

    handlers!.onTaskOutput?.('s1', 'main', 'task-1', 0, 'hello');
    expect(taskOutputOf('s1', 'main', 'task-1')).toEqual({ status: 'ready', text: 'hello' });

    handlers!.onTaskOutputFailed?.('s1', 'main', 'task-1');
    expect(taskOutputOf('s1', 'main', 'task-1')).toEqual({ status: 'failed' });
  });
});
