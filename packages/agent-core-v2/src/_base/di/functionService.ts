import { isPromiseLike, type EffectResult } from '../lifecycle/disposer';
import { Ledger } from '../lifecycle/ledger';
import { storeCustomDependency, type ServiceIdentifier } from './instantiation';
import {
  FiberProtocolError,
  FiberState,
  type Fiber,
  type ServiceClassRecipe,
  type ServiceFunctionRecipe,
} from './fiber';

function isEffectResult(out: unknown): boolean {
  if (out === undefined || typeof out === 'function' || isPromiseLike(out)) return true;
  if (out !== null && typeof out === 'object') {
    return Symbol.iterator in out || Symbol.asyncIterator in out;
  }
  return false;
}

export function fromFunctionRecipe(recipe: ServiceFunctionRecipe): ServiceClassRecipe {
  const inject = [...(recipe.inject ?? [])];
  const label = recipe.name || 'functionService';

  const createInstance = function (this: unknown, ...deps: unknown[]): unknown {
    const ledger = new Ledger(`function-service:${label}`);
    const resolved = new Map<ServiceIdentifier<unknown>, unknown>();
    inject.forEach((id, index) => resolved.set(id, deps[index]));

    const unsupported = (method: string): never => {
      throw new FiberProtocolError(`${method} is not available inside a function service body`);
    };
    const facade = {
      name: label,
      state: FiberState.Active,
      config: undefined,
      provide: () => unsupported('provide'),
      effect: (body: Parameters<Ledger['effect']>[0], effectLabel?: string) =>
        ledger.effect(body, effectLabel),
      on: () => unsupported('on'),
      get: <T,>(id: ServiceIdentifier<T>): T => {
        if (!resolved.has(id as ServiceIdentifier<unknown>)) {
          throw new FiberProtocolError(
            `service '${label}' resolves undeclared dependency '${String(id)}' — declare it in the recipe inject list`,
          );
        }
        return resolved.get(id as ServiceIdentifier<unknown>) as T;
      },
      ref: () => unsupported('ref'),
    } as unknown as Fiber;

    const out: unknown = recipe(facade, undefined);
    if (isEffectResult(out)) {
      ledger.effect(() => out as EffectResult, label);
      return {
        dispose: () => ledger.teardown('unload'),
      };
    }

    if (out !== null && (typeof out === 'object' || typeof out === 'function')) {
      const target = out as Record<string, unknown>;
      const originalDispose =
        typeof target['dispose'] === 'function'
          ? (target['dispose'] as () => void | Promise<void>).bind(out)
          : undefined;
      Object.defineProperty(target, 'dispose', {
        configurable: true,
        enumerable: false,
        value: async () => {
          if (originalDispose !== undefined) await originalDispose();
          await ledger.teardown('unload');
        },
      });
      return out;
    }

    throw new TypeError(
      `function service '${label}' must return void, a cleanup function, an iterable of cleanups, or an object to expose`,
    );
  };

  inject.forEach((id, index) => {
    storeCustomDependency(id, 'instance', createInstance, index);
  });
  return createInstance as unknown as ServiceClassRecipe;
}
