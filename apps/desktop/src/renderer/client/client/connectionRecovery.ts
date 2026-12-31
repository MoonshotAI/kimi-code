import { traceClientEvent, traceKeyEvent } from '../lib/trace';
import { getEventConn } from '../stores/connection';
import { sessionsStore } from '../stores/sessions';

export function recoverConnection(): void {
  const conn = getEventConn();
  if (conn === null) return;
  const { open, stale } = conn.health();
  if (open && !stale) return;
  traceKeyEvent('ws:stale-reconnect', {
    sessionId: sessionsStore().activeSessionId,
    status: stale ? 'stale' : 'closed',
  });
  traceClientEvent('ws: page resumed without a live socket, reconnecting', {
    activeSessionId: sessionsStore().activeSessionId,
    stale,
  });
  conn.reconnect();
}
