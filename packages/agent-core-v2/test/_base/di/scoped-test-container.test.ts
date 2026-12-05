import { beforeEach, describe, expect, it } from 'vitest';

import { createDecorator } from '#/_base/di/instantiation';
import { DisposableStore } from '#/_base/di/lifecycle';
import { ILogService, noopLogService } from '#/_base/log/log';
import { LifecycleScope } from '#/app/scopes';
import {
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { createScopedTestHost, createServices, stubPair } from '#/_base/di/test';

interface IGreeter {
  greet(): string;
}
interface IConsumer {
  label(): string;
}

const IGreeter = createDecorator<IGreeter>('container-greeter');
const IConsumer = createDecorator<IConsumer>('container-consumer');

class Consumer implements IConsumer {
  constructor(@IGreeter private readonly greeter: IGreeter) {}
  label(): string {
    return `consumed:${this.greeter.greet()}`;
  }
}

describe('scoped test container', () => {
  beforeEach(() => {
    _clearScopedRegistryForTests();
    registerScopedService(LifecycleScope.Session, IConsumer, Consumer);
  });

  it('injects a stubbed ancestor dependency into a child-layer service', () => {
    const stubGreeter: IGreeter = { greet: () => 'hello-from-stub' };
    const host = createScopedTestHost([stubPair(IGreeter, stubGreeter)]);
    const session = host.child(LifecycleScope.Session, 's1');

    const consumer = session.accessor.get(IConsumer);
    expect(consumer.label()).toBe('consumed:hello-from-stub');

    host.dispose();
  });

  it('stubs are isolated per scope (sibling scopes see different seeds)', () => {
    const host = createScopedTestHost();
    const s1 = host.child(LifecycleScope.Session, 's1', [
      stubPair(IGreeter, { greet: () => 'one' }),
    ]);
    const s2 = host.child(LifecycleScope.Session, 's2', [
      stubPair(IGreeter, { greet: () => 'two' }),
    ]);

    expect(s1.accessor.get(IGreeter).greet()).toBe('one');
    expect(s2.accessor.get(IGreeter).greet()).toBe('two');

    host.dispose();
  });

  it('childOf builds deeper (Agent) scopes under a given parent', () => {
    const host = createScopedTestHost([stubPair(IGreeter, { greet: () => 'deep' })]);
    const session = host.child(LifecycleScope.Session, 's1');
    const agent = host.childOf(session, LifecycleScope.Agent, 'main', [
      stubPair(IGreeter, { greet: () => 'agent-local' }),
    ]);

    expect(agent.accessor.get(IGreeter).greet()).toBe('agent-local');
    expect(session.accessor.get(IGreeter).greet()).toBe('deep');

    host.dispose();
  });
});

describe('createServices', () => {
  it('throws on unregistered dependencies by default and only injects undefined when strict is false', () => {
    const disposables = new DisposableStore();
    try {
      const strictIx = createServices(disposables, {
        additionalServices: (reg) => reg.define(IConsumer, Consumer),
      });
      expect(() => strictIx.get(IConsumer)).toThrow(
        '[createInstance] container-consumer depends on container-greeter which is NOT registered.',
      );

      const looseIx = createServices(disposables, {
        strict: false,
        additionalServices: (reg) => reg.define(IConsumer, Consumer),
      });
      expect(looseIx.get(IConsumer)).toBeInstanceOf(Consumer);
    } finally {
      disposables.dispose();
    }
  });

  it('provides a noop logger by default without overriding an explicitly registered logger', () => {
    const disposables = new DisposableStore();
    try {
      const defaultIx = createServices(disposables);
      expect(defaultIx.get(ILogService)).toBe(noopLogService);

      const custom: ILogService = { ...noopLogService, level: 'debug' };
      const customIx = createServices(disposables, {
        additionalServices: (reg) => reg.defineInstance(ILogService, custom),
      });
      expect(customIx.get(ILogService)).toBe(custom);
    } finally {
      disposables.dispose();
    }
  });
});
