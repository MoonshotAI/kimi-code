import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { ProjectMessageRecord } from './projectTypes';

export interface SendProjectMessageInput {
  readonly fromAgentId: string;
  readonly to: string;
  readonly summary: string;
  readonly content: string;
  readonly delivery?: 'turn' | 'steer';
  readonly turnId?: number;
  readonly isSystemFallback?: boolean;
}

export interface SendProjectMessageResult {
  readonly message: ProjectMessageRecord;
  readonly targetAgentId: string;
  readonly targetLabel: string;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
}

export interface ISessionMessagingService {
  readonly _serviceBrand: undefined;

  sendMessage(input: SendProjectMessageInput): Promise<SendProjectMessageResult>;
  listMessages(opts?: { readonly limit?: number }): Promise<readonly ProjectMessageRecord[]>;
  hasSentToCoordinatorInTurn(agentId: string, turnId: number): boolean;
  clearTurnTracking(agentId: string, turnId: number): void;
  resetBounceCounter(): void;
}

export const ISessionMessagingService: ServiceIdentifier<ISessionMessagingService> =
  createDecorator<ISessionMessagingService>('sessionMessagingService');
