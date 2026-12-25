import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

import type { PendingProjectMessage, ProjectMessageRecord, ProjectMessageReport } from './projectTypes';

export interface SendProjectMessageInput {
  /** Chosen by the app for a message it may have to send again; made up when absent. */
  readonly id?: string;
  readonly fromAgentId: string;
  /** 'coordinator', a thread id, or several thread ids (coordinator only). */
  readonly to: string | readonly string[];
  readonly summary: string;
  readonly content: string;
  readonly delivery?: 'turn' | 'steer';
  readonly turnId?: number;
  /** Sent by the app, not by the agent; never counts as a bounce. */
  readonly isSystemFallback?: boolean;
  /** The first message of a new thread; never counts as a bounce. */
  readonly isThreadBrief?: boolean;
  readonly report?: ProjectMessageReport;
  /** The content is the user's own words, word for word. Set by ForwardMessage alone, because it counts as said by the user. */
  readonly forwarded?: boolean;
  readonly note?: string;
  /** For a forwarded message: the end of what the coordinator had said before it. */
  readonly replyTo?: string;
  /** Media and file notices that came with the user's words. */
  readonly attachments?: readonly ContentPart[];
}

export interface SendProjectMessageResult {
  readonly message: ProjectMessageRecord;
  readonly targetAgentId: string;
  readonly targetLabel: string;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
  /** One entry per receiver, in the order given. */
  readonly deliveries: readonly {
    readonly targetAgentId: string;
    readonly targetLabel: string;
    readonly acceptedAs: 'turn' | 'steer' | 'queue';
  }[];
}

export interface ISessionMessagingService {
  readonly _serviceBrand: undefined;

  readonly onDidChangePendingMessages: Event<void>;

  sendMessage(input: SendProjectMessageInput): Promise<SendProjectMessageResult>;
  sendNow(messageId: string): Promise<void>;
  listMessages(opts?: { readonly limit?: number }): Promise<readonly ProjectMessageRecord[]>;
  listPendingMessages(targetAgentId?: string): readonly PendingProjectMessage[];
  hasSentToCoordinatorInTurn(agentId: string, turnId: number): boolean;
  clearTurnTracking(agentId: string, turnId: number): void;
  resetBounceCounter(): void;
}

export const ISessionMessagingService: ServiceIdentifier<ISessionMessagingService> =
  createDecorator<ISessionMessagingService>('sessionMessagingService');
