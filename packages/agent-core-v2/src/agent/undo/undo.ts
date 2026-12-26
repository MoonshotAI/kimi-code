import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface UndoAvailability {
  readonly maxTurns: number;
  readonly stoppedAtCompaction: boolean;
}

export interface SentPrompt {
  readonly promptId?: string;
  readonly outcome: 'ended' | 'failed' | 'blocked' | 'open';
  readonly error?: string;
}

export interface IAgentConversationUndoService {
  readonly _serviceBrand: undefined;

  availability(): UndoAvailability;
  sentPrompts(): readonly SentPrompt[];
  undo(turns: number): Promise<number>;
}

export const IAgentConversationUndoService: ServiceIdentifier<IAgentConversationUndoService> =
  createDecorator<IAgentConversationUndoService>('agentConversationUndoService');
