import type { Message } from '#/llm/message';
import type { HookPoint, LoopHooks, ToolBatchStartingDecision } from '#/loop/contract/hook';
import type { QueuedItem } from '#/loop/contract/inbox';
import type { Cause } from '#/loop/contract/outcome';
import { hookFailureCause } from '#/hook/loop/failure';
import {
  isMessageAppendingDecision,
  isStepContinuingVerdict,
  isStepStartingDecision,
  isStepStoppingVerdict,
  isToolBatchStartingDecision,
} from '#/hook/loop/run';
import {
  createHookRegistry,
  type HookChainControl,
  type HookChains,
  type HookFailure,
  type HookImplementerRegistrar,
  type HookItem,
  type HookRegistrar,
  type HookRegistry,
} from '#/hook/registry';

interface ItemRun<D> {
  decision?: D;
  failure?: HookFailure;
  blocked?: Cause;
}

function itemFailure(item: HookItem, control: HookChainControl, error: unknown): ItemRun<never> {
  const blocking = item.onFailure === 'block';
  const cause = blocking ? hookFailureCause(item.point as HookPoint, error, item.id) : undefined;
  const failure = control.fail(item, error, cause);
  return { failure, blocked: cause };
}

function itemDecision<D>(
  item: HookItem,
  control: HookChainControl,
  value: unknown,
  isValid: (value: unknown) => value is D,
): ItemRun<D> {
  try {
    if (value === undefined) return {};
    if (isValid(value)) return { decision: value };
    throw new Error(`invalid ${item.point} hook result`);
  } catch (error) {
    return itemFailure(item, control, error);
  }
}

async function runItem<D>(
  item: HookItem,
  control: HookChainControl,
  args: readonly unknown[],
  isValid: (value: unknown) => value is D,
): Promise<ItemRun<D>> {
  try {
    const value = await control.invoke(item, args);
    return itemDecision(item, control, value, isValid);
  } catch (error) {
    return itemFailure(item, control, error);
  }
}

function signed(cause: Cause, item: HookItem): Cause {
  return cause.by === undefined ? { ...cause, by: item.id } : cause;
}

async function runFirst<D extends { readonly cause: Cause }>(
  items: readonly HookItem[],
  args: readonly unknown[],
  control: HookChainControl,
  isValid: (value: unknown) => value is D,
  blocked: (cause: Cause) => D | undefined,
): Promise<D | undefined> {
  for (const item of items) {
    const run = await runItem(item, control, args, isValid);
    if (run.decision !== undefined) return { ...run.decision, cause: signed(run.decision.cause, item) };
    if (run.blocked !== undefined) return blocked(run.blocked);
  }
  return undefined;
}

const chains: HookChains<LoopHooks> = {
  'turn.starting': async (items, [event, signal], control) => {
    for (const item of items) {
      try {
        await control.invoke(item, [event, signal]);
      } catch (error) {
        control.fail(item, error);
      }
    }
  },
  'turn.ending': async (items, [event, signal], control) => {
    for (const item of items) {
      try {
        await control.invoke(item, [event, signal]);
      } catch (error) {
        control.fail(item, error);
      }
    }
  },
  'message.appending': async (items, [event, signal], control) => {
    let message: Message = event.item.message;
    for (const item of items) {
      const current = { ...event, item: { ...event.item, message } as QueuedItem };
      const run = await runItem(item, control, [current, signal], isMessageAppendingDecision);
      message = run.decision?.message ?? message;
      const decided = run.decision?.blocked;
      const blocked = decided === undefined ? run.blocked : signed(decided, item);
      if (blocked !== undefined) return { message, blocked };
    }
    return message === event.item.message ? undefined : { message };
  },
  'step.starting': async (items, [event, signal], control) => {
    for (const item of items) {
      const run = await runItem(item, control, [event, signal], isStepStartingDecision);
      const decided = run.decision?.blocked;
      const blocked = decided === undefined ? run.blocked : signed(decided, item);
      if (blocked !== undefined) return { blocked };
    }
    return undefined;
  },
  'tool.batch-starting': async (items, [event, signal], control): Promise<ToolBatchStartingDecision | undefined> => {
    for (const item of items) {
      const run = await runItem(item, control, [event, signal], isToolBatchStartingDecision);
      if (run.decision !== undefined) {
        return {
          blocked: signed(run.decision.blocked, item),
          ...(run.decision.result === undefined ? {} : { result: run.decision.result }),
        };
      }
      if (run.blocked !== undefined) return { blocked: run.blocked };
    }
    return undefined;
  },
  'step.stopping': (items, [event, signal], control) =>
    runFirst(items, [event, signal], control, isStepStoppingVerdict, () => undefined),
  'step.continuing': (items, [event, signal], control) =>
    runFirst(items, [event, signal], control, isStepContinuingVerdict, (cause) => ({ type: 'blocked' as const, cause })),
};

export type LoopHookRegistry = Omit<HookRegistry<LoopHooks>, 'add' | 'addImplementer'> & {
  readonly hook: LoopHooks;
  readonly addLoopHook: HookRegistrar<LoopHooks, string>;
  readonly addLoopImplementer: HookImplementerRegistrar<LoopHooks, string>;
};

export function createLoopHookRegistry(): LoopHookRegistry {
  const { hook, registry } = createHookRegistry(chains);
  const { add, addImplementer, ...rest } = registry;
  return { ...rest, hook, addLoopHook: add, addLoopImplementer: addImplementer };
}
