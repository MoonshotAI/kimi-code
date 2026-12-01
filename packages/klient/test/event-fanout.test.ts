import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { IDisposable, KlientChannel, ScopeRef } from '../src/core/channel.js';
import { EventHub } from '../src/core/events/hub.js';
import type { EventRegistration } from '../src/contract/types';
import { createMemoryDispatcher, type ScopeLike } from '../src/transports/memory/dispatcher.js';

interface FakeBus {
  subscribe(listener: (event: unknown) => void): IDisposable;
}

function fakeScope(): { scope: ScopeLike; emit: (event: unknown) => void } {
  const listeners: Array<(event: unknown) => void> = [];
  const bus: FakeBus = {
    subscribe(listener) {
      listeners.push(listener);
      return {
        dispose: () => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        },
      };
    },
  };
  const scope = {
    accessor: {
      get: () => bus,
    },
  } as unknown as ScopeLike;
  return {
    scope,
    emit: (event) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

describe('memory dispatcher event payloads', () => {
  it('clones event payloads by default so in-process consumers see wire data', async () => {
    const { scope, emit } = fakeScope();
    const dispatcher = createMemoryDispatcher(scope);
    const received: unknown[] = [];
    dispatcher.listen({}, { kind: 'stream', name: 'events' }, (data) => {
      received.push(data);
    });
    await Promise.resolve();
    await Promise.resolve();

    const event = { type: 'test.event', nested: { value: 1 } };
    emit(event);

    expect(received).toHaveLength(1);
    expect(received[0]).not.toBe(event);
    expect(received[0]).toEqual(event);
  });

  it('hands the live payload through when the transport already serializes the frame', async () => {
    const { scope, emit } = fakeScope();
    const dispatcher = createMemoryDispatcher(scope, { cloneEventPayloads: false });
    const received: unknown[] = [];
    dispatcher.listen({}, { kind: 'stream', name: 'events' }, (data) => {
      received.push(data);
    });
    await Promise.resolve();
    await Promise.resolve();

    const event = { type: 'test.event', nested: { value: 1 } };
    emit(event);

    expect(received).toHaveLength(1);
    // No JSON round-trip: the IPC host encodes the frame itself.
    expect(received[0]).toBe(event);
  });
});

describe('event hub fan-out', () => {
  it('routes a payload without enumerating every registration', () => {
    const handlers: Array<(data: unknown) => void> = [];
    const channel: KlientChannel = {
      call: () => Promise.resolve(undefined),
      stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) }),
      listen: (
        _scope: ScopeRef,
        _source: { kind: string; name?: string; service?: string; event?: string },
        handler: (data: unknown) => void,
      ) => {
        handlers.push(handler);
        return { dispose: () => undefined };
      },
      close: () => Promise.resolve(),
    } as unknown as KlientChannel;

    const base: Record<string, EventRegistration> = {
      'alpha.changed': { kind: 'stream', name: 'events', type: 'alpha', schema: z.unknown() },
      'beta.changed': { kind: 'stream', name: 'events', type: 'beta', schema: z.unknown() },
      'gamma.changed': { kind: 'stream', name: 'other', schema: z.unknown() },
      'delta.changed': { kind: 'bus', type: 'delta', schema: z.unknown() },
    };

    let enumerations = 0;
    const registrations = new Proxy(base, {
      ownKeys(target) {
        enumerations += 1;
        return Reflect.ownKeys(target);
      },
    });

    const hub = new EventHub<Record<string, unknown>>(channel, false, {}, registrations);
    const seen: string[] = [];
    hub.on('alpha.changed', () => seen.push('alpha'));
    hub.on('beta.changed', () => seen.push('beta'));
    hub.on('gamma.changed', () => seen.push('gamma'));
    hub.on('delta.changed', () => seen.push('delta'));

    // Only the one-off index build may enumerate the registration table.
    enumerations = 0;
    for (let i = 0; i < 25; i += 1) {
      for (const handler of handlers) handler({ type: 'alpha', seq: i });
    }

    expect(seen.filter((name) => name === 'alpha')).toHaveLength(25);
    expect(seen.filter((name) => name === 'beta')).toHaveLength(0);
    expect(enumerations).toBe(0);
  });
});
