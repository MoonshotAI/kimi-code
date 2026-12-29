import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import {
  bindServerShutdownSignal,
  createRequestAbortControl,
  SERVER_SHUTTING_DOWN_MESSAGE,
  withClientDisconnectSignal,
} from '../../src/lib/clientDisconnect';

class MockServerResponse extends EventEmitter {
  destroyed = false;
  writableFinished = false;
}

describe('clientDisconnect', () => {
  it('aborts and marks clientDisconnected when raw closes before finishing', async () => {
    const raw = new MockServerResponse();
    const shutdown = new AbortController();
    bindServerShutdownSignal(raw, shutdown.signal);

    let capturedSignal: AbortSignal | undefined;
    let clientDisconnectedAfter = false;
    let serverShuttingDownAfter = false;

    await withClientDisconnectSignal({ raw }, async (signal, control) => {
      capturedSignal = signal;
      expect(signal.aborted).toBe(false);
      raw.destroyed = true;
      raw.emit('close');
      clientDisconnectedAfter = control.clientDisconnected();
      serverShuttingDownAfter = control.serverShuttingDown();
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(clientDisconnectedAfter).toBe(true);
    expect(serverShuttingDownAfter).toBe(false);
    expect(raw.listenerCount('close')).toBe(0);
  });

  it('does not abort when raw closes after writableFinished is true', async () => {
    const raw = new MockServerResponse();
    const control = createRequestAbortControl({ raw });
    try {
      raw.writableFinished = true;
      raw.emit('close');
      expect(control.signal.aborted).toBe(false);
      expect(control.clientDisconnected()).toBe(false);
      expect(control.serverShuttingDown()).toBe(false);
    } finally {
      control.dispose();
    }
    expect(raw.listenerCount('close')).toBe(0);
  });

  it('starts aborted when raw was already destroyed before entering the helper', () => {
    const raw = new MockServerResponse();
    raw.destroyed = true;
    const control = createRequestAbortControl({ raw });
    try {
      expect(control.signal.aborted).toBe(true);
      expect(control.clientDisconnected()).toBe(true);
      expect(control.serverShuttingDown()).toBe(false);
    } finally {
      control.dispose();
    }
  });

  it('aborts with serverShuttingDown when the bound server shutdown signal fires while the socket stays open', () => {
    const raw = new MockServerResponse();
    const shutdown = new AbortController();
    bindServerShutdownSignal(raw, shutdown.signal);

    const control = createRequestAbortControl({ raw });
    try {
      expect(control.signal.aborted).toBe(false);
      const reason = new Error(SERVER_SHUTTING_DOWN_MESSAGE);
      shutdown.abort(reason);
      expect(control.signal.aborted).toBe(true);
      expect(control.signal.reason).toBe(reason);
      expect(control.clientDisconnected()).toBe(false);
      expect(control.serverShuttingDown()).toBe(true);
    } finally {
      control.dispose();
    }
  });

  it('starts aborted when the server is already shutting down', () => {
    const raw = new MockServerResponse();
    const shutdown = new AbortController();
    const reason = new Error(SERVER_SHUTTING_DOWN_MESSAGE);
    shutdown.abort(reason);
    bindServerShutdownSignal(raw, shutdown.signal);

    const control = createRequestAbortControl({ raw });
    try {
      expect(control.signal.aborted).toBe(true);
      expect(control.signal.reason).toBe(reason);
      expect(control.clientDisconnected()).toBe(false);
      expect(control.serverShuttingDown()).toBe(true);
    } finally {
      control.dispose();
    }
  });

  it('removes both raw and server shutdown listeners when disposed', () => {
    const raw = new MockServerResponse();
    const shutdown = new AbortController();
    bindServerShutdownSignal(raw, shutdown.signal);

    const control = createRequestAbortControl({ raw });
    control.dispose();

    expect(raw.listenerCount('close')).toBe(0);
    shutdown.abort(new Error(SERVER_SHUTTING_DOWN_MESSAGE));
    expect(control.signal.aborted).toBe(false);
  });

  it('handles replies without a raw socket safely', async () => {
    let aborted = true;
    await withClientDisconnectSignal({}, async (signal, control) => {
      aborted = signal.aborted;
      expect(control.clientDisconnected()).toBe(false);
      expect(control.serverShuttingDown()).toBe(false);
    });
    expect(aborted).toBe(false);
  });
});
