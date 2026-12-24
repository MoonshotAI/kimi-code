import { createHash } from 'node:crypto';

import type { Message } from '@moonshot-ai/core/llm/message';

import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import type { ILogService } from '#/_base/log/log';
import type { IAgentLoopService } from '#/agent/loop/loop';

import type { IAgentReminderService } from './reminderService';
import type { ReminderFold, ReminderRegistration } from './types';

export interface HashReminderState {
  readonly hash?: string;
}

export interface HashReminderDisclosure {
  readonly hash: string;
}

export function hashReminderText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function reminderOriginOf(message: Message): PromptOrigin | undefined {
  const contextOrigin = (message as ContextMessage).origin;
  if (contextOrigin !== undefined) return contextOrigin;
  return message.attributes?.origin as PromptOrigin | undefined;
}

export function hashStateFold(variant: string): ReminderFold<HashReminderState> {
  return {
    initial: () => ({}),
    reduce: (state, message) => {
      const origin = reminderOriginOf(message);
      if (origin?.kind === 'compaction_summary') return {};
      if (origin?.kind !== 'injection' || origin.variant !== variant) return state;
      const hash = (origin.disclosure as HashReminderDisclosure | undefined)?.hash;
      return typeof hash === 'string' && hash.length > 0 ? { hash } : {};
    },
  };
}

export interface HashReminderSnapshot {
  readonly content: string;
  readonly hash: string;
  readonly empty?: boolean;
}

export function registerHashReminder(
  reminder: IAgentReminderService,
  variant: string,
  loop: IAgentLoopService,
  log: ILogService,
  label: string,
  resolve: (signal?: AbortSignal) => Promise<HashReminderSnapshot | undefined>,
): ReminderRegistration {
  return reminder.registerState<HashReminderState>(
    variant,
    hashStateFold(variant),
    async (state, { signal }) => {
      try {
        if (loop.data().profileName === undefined) return undefined;
        const snapshot = await resolve(signal);
        if (loop.data().profileName === undefined) return undefined;
        if (snapshot === undefined || snapshot.hash === state.hash) return undefined;
        if (snapshot.empty === true && state.hash === undefined) return undefined;
        return {
          content: snapshot.content,
          disclosure: { hash: snapshot.hash },
        };
      } catch (error) {
        signal?.throwIfAborted();
        log.warn(`${label} reminder compute failed`, { error });
        return undefined;
      }
    },
  );
}
