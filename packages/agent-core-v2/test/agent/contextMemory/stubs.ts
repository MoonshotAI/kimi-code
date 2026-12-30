import type { ServiceRegistration } from '#/_base/di/test';
import { buildContextCompactionShape, defaultCompactionRetention, type ContextCompactionShape, type ContextCompactionShapeInput } from '#/agent/contextMemory/compactionHandoff';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextFoldEvents';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { CompactionCompleted } from '#/features/compaction/compactionOps';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus, type ISessionEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { IWireService } from '#/wire/wire';
import {
  createAssistantMessage,
  createSystemMessage,
  createToolMessage,
  createUserMessage,
  type AssistantMessageAttributes,
  type Message,
  type MessageAttributes,
  type ToolMessageAttributes,
  type UserMessageAttributes,
} from '@moonshot-ai/core/llm/message';
import { emptyUsage, toPublicUsage } from '@moonshot-ai/core/llm/usage';
import type { IEventDispatcher } from '#/state/eventDispatcher';

import { stubAgentWire } from '../../wire/stubs';
import { stubAgentContext } from '../agentContext/stubs';
import { stubLoopWithHooks, type StubLoop } from '../loop/stubs';

export function coreMessageFromContext(entry: ContextMessage): Message {
  const base: MessageAttributes = {
    ...entry.attributes,
    ...(entry.origin === undefined ? {} : { origin: entry.origin }),
    ...(entry.partial === true ? { partial: true } : {}),
    ...(entry.llmTiming === undefined ? {} : { llmTiming: entry.llmTiming }),
    ...(entry.note === undefined ? {} : { note: entry.note }),
    ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
  };
  switch (entry.role) {
    case 'system':
      return createSystemMessage(
        entry.content,
        Object.keys(base).length === 0 ? undefined : base,
        entry.tools,
      );
    case 'user': {
      const attributes: UserMessageAttributes = {
        ...base,
        ...(entry.id === undefined ? {} : { promptId: entry.id }),
      };
      return createUserMessage(
        entry.content,
        Object.keys(attributes).length === 0 ? undefined : attributes,
      );
    }
    case 'assistant': {
      const usage = entry.attributes?.usage ?? (entry.usage === undefined
        ? (entry.partial === true || entry.attributes?.partial === true ? undefined : emptyUsage())
        : toPublicUsage(entry.usage));
      const attributes: AssistantMessageAttributes = {
        ...base,
        ...(entry.providerMessageId === undefined ? {} : { messageId: entry.providerMessageId }),
        ...(usage === undefined ? {} : { usage }),
      };
      return createAssistantMessage(
        entry.content,
        entry.toolCalls,
        Object.keys(attributes).length === 0 ? undefined : attributes,
      );
    }
    case 'tool': {
      const attributes: ToolMessageAttributes = {
        ...base,
        ...(entry.isError === true ? { isError: true } : {}),
      };
      return createToolMessage(
        entry.toolCallId,
        entry.content,
        Object.keys(attributes).length === 0 ? undefined : attributes,
      );
    }
  }
}

export function appendContext(loop: IAgentLoopService, ...messages: readonly ContextMessage[]): void {
  loop.remind(...messages.map(coreMessageFromContext));
  loop.flushReminders();
}

export function compactContext(
  loop: IAgentLoopService,
  input: ContextCompactionShapeInput,
  effects?: { readonly dispatcher: IEventDispatcher },
): Omit<ContextCompactionShape, 'messages'> {
  const shape = buildContextCompactionShape(
    loop.messages(),
    { retentionStrategy: defaultCompactionRetention.id, ...input },
    undefined,
    defaultCompactionRetention,
  );
  const { messages: _messages, ...result } = shape;
  void _messages;
  loop.replaceHistory(shape.messages, 'compaction', () => {
    if (effects === undefined) return;
    void effects.dispatcher.dispatch(new ContextApplyCompaction({ agentId: 'main', ...result }));
  });
  return result;
}

export interface StubContextMemory extends StubLoop {
  beginTurn(): void;
  undo(count: number): { readonly cutIndex: number; readonly removedCount: number; readonly stoppedAtCompaction: boolean };
}

function publishCompactionCompleted(eventBus: IEventBus | undefined, reason: string | undefined): void {
  if (eventBus === undefined || reason !== 'compaction') return;
  const event = new CompactionCompleted({
    agentId: 'main',
    result: {
      summary: '',
      compactedCount: 0,
      tokensBefore: 0,
      tokensAfter: 0,
    },
  });
  const sessionBus = eventBus as Partial<ISessionEventBus>;
  if (typeof sessionBus.activateAgent === 'function') {
    const context = stubAgentContext('main', 1);
    sessionBus.activateAgent(context);
    sessionBus.publish?.(event, context);
    return;
  }
  eventBus.publish(event);
}

export function stubContextMemory(eventBus?: IEventBus): StubContextMemory {
  const messages: Message[] = [];
  const turnStarts: number[] = [];
  let revision = 0;
  const base = stubLoopWithHooks();
  const replaceHistory = (entries: readonly Message[], reason?: string): boolean => {
    messages.splice(0, messages.length, ...entries);
    turnStarts.length = 0;
    revision += 1;
    publishCompactionCompleted(eventBus, reason);
    return true;
  };
  return {
    ...base,
    messages: () => messages,
    historyRevision: () => revision,
    replaceHistory,
    initializeHistory: async (entries) => {
      replaceHistory(entries);
    },
    beginTurn: () => {
      turnStarts.push(messages.length);
    },
    remind: (...entries) => {
      messages.push(...entries);
    },
    undo: (count) => {
      const cutIndex = turnStarts[turnStarts.length - count] ?? -1;
      if (cutIndex >= 0) {
        const deleteCount = messages.length - cutIndex;
        messages.splice(cutIndex, deleteCount);
        turnStarts.splice(turnStarts.length - count, count);
        revision += 1;
      }
      return {
        cutIndex,
        removedCount: cutIndex < 0 ? turnStarts.length : count,
        stoppedAtCompaction: false,
      };
    },
  };
}

export function registerContextMemoryServices(reg: ServiceRegistration): void {
  reg.defineInstance(IWireService, stubAgentWire());
  reg.define(IEventBus, EventBusService);
  reg.defineInstance(IAgentLoopService, stubContextMemory());
}
