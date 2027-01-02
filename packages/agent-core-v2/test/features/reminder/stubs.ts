import { toDisposable } from '#/_base/di/lifecycle';
import { appendContext } from '../../agent/contextMemory/stubs';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { CompactionCompleted } from '#/features/compaction/compactionOps';
import type { IAgentLoopService } from '#/agent/loop/loop';
import type { IEventBus } from '#/app/event/eventBus';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import type {
  ContextInjectionContent,
  ContextInjectionMessage,
  ContextInjectionProvider,
  ContextInjectionResult,
  ReminderFold,
  ReminderNotification,
  StateReminderCompute,
} from '#/features/reminder/types';

export function createReminderStub(input: {
  register?<D>(variant: string, provider: ContextInjectionProvider<D>): { dispose(): void };
  registerState?<S>(
    variant: string,
    fold: ReminderFold<S>,
    compute: StateReminderCompute<S>,
  ): { dispose(): void };
  notify?(content: string, notification: ReminderNotification): void;
} = {}): IAgentReminderService {
  return {
    _serviceBrand: undefined,
    register: input.register ?? (() => toDisposable(() => {})),
    registerState: input.registerState ?? (() => toDisposable(() => {})),
    notify: input.notify ?? (() => {}),
  };
}

export function createReminderHarness(
  loop: IAgentLoopService,
  context: IAgentLoopService,
  eventBus?: IEventBus,
): IAgentReminderService {
  const entries = new Map<string, ContextInjectionProvider>();
  let rearm = false;
  eventBus?.subscribe(CompactionCompleted, () => {
    rearm = true;
  });
  loop.addLoopHook({
    id: 'test-reminder',
    point: 'step.starting',
    hook: async ({ step }) => {
      const isNewTurn = step === 1 || rearm;
      rearm = false;
      for (const [variant, provider] of entries) {
        const history = context.messages();
        const positions = history.flatMap((message, index) => {
          const origin = message.attributes?.origin as PromptOrigin | undefined;
          return origin?.kind === 'injection' && origin.variant === variant ? [index] : [];
        });
        const lastInjectedAt = positions.at(-1) ?? null;
        const lastInjection = lastInjectedAt === null ? undefined : history[lastInjectedAt];
        const lastOrigin = lastInjection?.attributes?.origin as PromptOrigin | undefined;
        const value = await provider({
          injectedPositions: positions,
          lastInjectedAt,
          lastInjection,
          lastDisclosure: lastOrigin?.kind === 'injection'
            ? lastOrigin.disclosure
            : undefined,
          isNewTurn,
        });
        if (value === undefined) continue;
        const result: ContextInjectionResult =
          typeof value === 'object' && !Array.isArray(value) && 'content' in value
            ? value
            : { content: value as ContextInjectionContent };
        const origin = { kind: 'injection' as const, variant, disclosure: result.disclosure };
        const content = result.content;
        if (typeof content === 'string') {
          if (content.trim().length === 0) continue;
          appendContext(context,{
            role: 'user',
            content: [{ type: 'text', text: wrapSystemReminder(content) }],
            origin,
          });
          continue;
        }
        if (Array.isArray(content)) {
          if (content.length === 0) continue;
          appendContext(context,{ role: 'user', content: [...content], origin });
          continue;
        }
        const message = (content as { readonly message: ContextInjectionMessage }).message;
        if (message.content.length === 0 && (message.tools === undefined || message.tools.length === 0)) {
          continue;
        }
        if (message.role === 'system') {
          appendContext(context,{
            role: 'system',
            content: [...message.content],
            tools: message.tools === undefined ? undefined : [...message.tools],
            origin,
          });
        } else {
          appendContext(context,{ role: 'user', content: [...message.content], origin });
        }
      }
    },
  });
  return createReminderStub({
    register: (variant, provider) => {
      entries.set(variant, provider as ContextInjectionProvider);
      return toDisposable(() => { entries.delete(variant); });
    },
    notify: (content, notification) => {
      appendContext(context, {
        role: 'user',
        content: [{ type: 'text', text: wrapSystemReminder(content) }],
        origin: {
          kind: 'injection',
          variant: notification.variant,
          ownerPromptId: notification.ownerPromptId,
        },
      });
    },
  });
}
