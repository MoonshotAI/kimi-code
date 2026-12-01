import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface IAgentToolSelectAnnouncementsService {
  readonly _serviceBrand: undefined;
  dispose(): void;
}

export const IAgentToolSelectAnnouncementsService: ServiceIdentifier<IAgentToolSelectAnnouncementsService> =
  createDecorator<IAgentToolSelectAnnouncementsService>('agentToolSelectAnnouncementsService');
