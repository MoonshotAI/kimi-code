import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface PromptSubmissionAck {
  readonly promptId: string;
  readonly submitted: true;
  readonly acceptedAs: 'turn' | 'steer' | 'queue';
  readonly steered?: boolean;
}

export interface IRestGateway {
  readonly _serviceBrand: undefined;

  prompt(
    sessionId: string,
    agentId: string,
    input: string,
  ): Promise<PromptSubmissionAck>;
  cancel(sessionId: string, agentId: string, reason?: string): Promise<void>;
  getStatus(sessionId: string): Promise<unknown>;
  flushLogs(sessionId: string): Promise<void>;
  flushGlobalLogs(): Promise<void>;
}

export const IRestGateway: ServiceIdentifier<IRestGateway> =
  createDecorator<IRestGateway>('restGateway');

export interface IWSGateway {
  readonly _serviceBrand: undefined;

  connect(connectionId: string): void;
  broadcast(sessionId: string, event: unknown): void;
}

export const IWSGateway: ServiceIdentifier<IWSGateway> =
  createDecorator<IWSGateway>('wsGateway');
