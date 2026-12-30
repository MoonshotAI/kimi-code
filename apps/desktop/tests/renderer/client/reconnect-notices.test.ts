import { afterEach, expect, it } from 'vitest';
import type { KimiEventHandlers } from '../../../src/renderer/core/api';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setEventConn } from '../../../src/renderer/client/stores/connection';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import './clientModulesLoaded';

afterEach(() => {
  setEventConn(null);
  warningsStore().resetWarnings();
  resetClientApi();
  resetKimiClientDeps();
});

it('keeps a single visible warning per connection error away from the composer during retries', async () => {
  setKimiClientDeps({ t: key => key });
  let events: KimiEventHandlers | undefined;
  const api = createFakeKimiWebApi();
  initClientApi(createFakeKimiWebApi({
    connectEvents(handlers) {
      events = handlers;
      return api.connectEvents(handlers);
    },
  }));
  const { useKimiConnection } = await import('../../../src/renderer/client/composables');
  const { connectEventsIfNeeded } = useKimiConnection();
  connectEventsIfNeeded();
  if (!events) throw new Error('The event client did not connect.');
  const store = warningsStore();
  const retry = () => events!.onError(0, 'WebSocket error', false);
  retry();
  const first = store.warnings[0]!;
  retry();
  retry();
  expect(store.warnings).toHaveLength(1);
  expect(store.warnings[0]).toBe(first);
  expect(first).toMatchObject({ severity: 'error', position: 'top-right', message: 'WebSocket error' });
  events.onError(0, 'Invalid event frame', false);
  expect(store.warnings).toHaveLength(2);
  store.dismissWarning(first);
  retry();
  expect(store.warnings.map(notice => notice.message)).toEqual(['Invalid event frame', 'WebSocket error']);
  store.pushWarning({ title: 'Cannot connect', severity: 'error', message: 'The send failed.' });
  store.dismissWsError();
  expect(store.warnings).toEqual([{ title: 'Cannot connect', severity: 'error', message: 'The send failed.', position: 'bottom-right' }]);
});

it('does not suppress a connection error because a different notice has the same message', () => {
  setKimiClientDeps({ t: key => key });
  const store = warningsStore();
  const message = 'WebSocket error';
  store.pushWarning({ severity: 'info', title: 'warnings.wsTitle', message });
  store.pushWarning({ severity: 'error', title: 'Other operation', message });
  store.pushWsError(message);
  expect(store.warnings).toHaveLength(3);
  expect(store.warnings[2]).toMatchObject({
    title: 'warnings.wsTitle', severity: 'error', message,
    details: [{ label: 'warnings.details.message', value: message }],
  });
  store.pushWsError('');
  expect(store.warnings[3]?.details).toEqual([]);
});
