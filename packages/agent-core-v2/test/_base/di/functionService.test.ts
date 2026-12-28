import { describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator } from '#/_base/di/instantiation';
import { InstantiationService } from '#/_base/di/instantiationService';
import type { Fiber, ServiceFunctionRecipe } from '#/_base/di/fiber';
import { fromFunctionRecipe } from '#/_base/di/functionService';
import { ServiceCollection } from '#/_base/di/serviceCollection';

describe('fromFunctionRecipe', () => {
  it('is injectable into other services with dependencies resolved before body runs, and disposes cleanup', async () => {
    interface IBar {
      readonly tag: 'bar';
    }
    interface IFoo {
      readonly _serviceBrand: undefined;
    }
    const IBar = createDecorator<IBar>('fn-svc-test-IBar');
    const IFoo = createDecorator<IFoo>('fn-svc-test-IFoo');

    const bar = new SyncDescriptor(class implements IBar {
      readonly tag = 'bar' as const;
    });

    let seenBar: IBar | undefined;
    const cleanup = vi.fn();
    const fooRecipe = Object.assign(
      (fiber: Fiber) => {
        seenBar = fiber.get(IBar);
        return cleanup;
      },
      { inject: [IBar] },
    ) as ServiceFunctionRecipe;

    class Consumer {
      constructor(@IFoo public readonly foo: IFoo) {}
    }
    const IConsumer = createDecorator<Consumer>('fn-svc-test-IConsumer');

    const ix = new InstantiationService(new ServiceCollection());
    ix.provide(IBar, bar);
    ix.provide(
      IFoo,
      new SyncDescriptor(fromFunctionRecipe(fooRecipe) as new (...args: any[]) => IFoo),
    );
    ix.provide(IConsumer, new SyncDescriptor(Consumer));

    const consumer = ix.invokeFunction((accessor) => accessor.get(IConsumer));
    expect(consumer.foo).toBeDefined();
    expect(seenBar).toBeDefined();
    expect(seenBar?.tag).toBe('bar');
    expect(cleanup).not.toHaveBeenCalled();

    await ix.disposeAsync();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('can be obtained via accessor.get without constructor injection', () => {
    interface IFoo {
      readonly _serviceBrand: undefined;
    }
    const IFoo = createDecorator<IFoo>('fn-svc-test-get-IFoo');
    const ran = vi.fn();
    const recipe: ServiceFunctionRecipe = () => {
      ran();
    };
    const ix = new InstantiationService(new ServiceCollection());
    ix.provide(IFoo, new SyncDescriptor(fromFunctionRecipe(recipe) as new (...args: any[]) => IFoo));
    const instance = ix.invokeFunction((accessor) => accessor.get(IFoo));
    expect(instance).toBeDefined();
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('exposes the returned object with callable methods to other services', () => {
    interface ICalc {
      double(value: number): number;
      readonly prefix: string;
    }
    interface IBase {
      readonly name: string;
      readonly offset: number;
    }
    interface IConsumer {
      result: number;
    }
    const ICalc = createDecorator<ICalc>('fn-expose-test-ICalc');
    const IBase = createDecorator<IBase>('fn-expose-test-IBase');
    const IConsumer = createDecorator<IConsumer>('fn-expose-test-IConsumer');

    const recipe = Object.assign(
      (fiber: Fiber): ICalc => {
        const base = fiber.get(IBase);
        return {
          prefix: base.name,
          double: (value) => (value + base.offset) * 2,
        };
      },
      { inject: [IBase] },
    ) as ServiceFunctionRecipe;

    class Consumer implements IConsumer {
      readonly result: number;
      constructor(@ICalc calc: ICalc) {
        this.result = calc.double(3);
      }
    }

    const ix = new InstantiationService(new ServiceCollection());
    ix.provide(IBase, { name: 'math', offset: 1 });
    ix.provide(
      ICalc,
      new SyncDescriptor(fromFunctionRecipe(recipe) as new (...args: any[]) => ICalc),
    );
    ix.provide(IConsumer, new SyncDescriptor(Consumer));

    const consumer = ix.invokeFunction((accessor) => accessor.get(IConsumer));
    expect(consumer.result).toBe(8);

    const calc = ix.invokeFunction((accessor) => accessor.get(ICalc));
    expect(calc.prefix).toBe('math');
    expect(calc.double(5)).toBe(12);
  });

  it('runs effect-registered and user cleanup when the exposed service is disposed', async () => {
    interface IExposed {
      ping(): string;
    }
    const IExposed = createDecorator<IExposed>('fn-expose-test-cleanup-IExposed');
    const effectCleanup = vi.fn();
    const userDispose = vi.fn();
    const recipe: ServiceFunctionRecipe = (fiber: Fiber) => {
      fiber.effect(() => effectCleanup);
      return {
        ping: () => 'pong',
        dispose: userDispose,
      } as IExposed & { dispose: () => void };
    };
    const ix = new InstantiationService(new ServiceCollection());
    ix.provide(
      IExposed,
      new SyncDescriptor(fromFunctionRecipe(recipe) as new (...args: any[]) => IExposed),
    );
    const exposed = ix.invokeFunction((accessor) => accessor.get(IExposed));
    expect(exposed.ping()).toBe('pong');
    expect(effectCleanup).not.toHaveBeenCalled();
    await ix.disposeAsync();
    expect(effectCleanup).toHaveBeenCalledTimes(1);
    expect(userDispose).toHaveBeenCalledTimes(1);
  });

  it('uses the same ServiceFunctionRecipe type for exposing an object', () => {
    interface IGreeter {
      greet(name: string): string;
    }
    const IGreeter = createDecorator<IGreeter>('fn-unified-expose-IGreeter');
    const IPrefix = createDecorator<string>('fn-unified-expose-IPrefix');
    const recipe: ServiceFunctionRecipe = Object.assign(
      (fiber: Fiber): IGreeter => {
        const suffix = fiber.get(IPrefix);
        return { greet: (name) => `${name}${suffix}` };
      },
      { inject: [IPrefix] },
    );

    const ix = new InstantiationService(new ServiceCollection());
    ix.provide(IPrefix, '!');
    ix.provide(IGreeter, new SyncDescriptor(fromFunctionRecipe(recipe) as new (...args: any[]) => IGreeter));
    const greeter = ix.invokeFunction((accessor) => accessor.get(IGreeter));
    expect(greeter.greet('hi')).toBe('hi!');
  });
});
