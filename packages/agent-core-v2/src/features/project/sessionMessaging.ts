import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

import type { PendingProjectMessage, ProjectMessageRecord } from './projectTypes';

export interface SendProjectMessageInput {
  readonly fromAgentId: string;
  readonly to: string;
  readonly summary: string;
  readonly content: string;
  readonly delivery?: 'turn' | 'steer';
  readonly turnId?: number;
  readonly isSystemFallback?: boolean;
  readonly forwarded?: boolean;
  readonly note?: string;
}

export interface SendProjectMessageResult {
  readonly message: ProjectMessageRecord;
  readonly targetAgentId: string;
  readonly targetLabel: string;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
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
