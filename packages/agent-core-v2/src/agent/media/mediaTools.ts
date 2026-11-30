import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface IAgentMediaToolsRegistrar {
  readonly _serviceBrand: undefined;
}

export const IAgentMediaToolsRegistrar: ServiceIdentifier<IAgentMediaToolsRegistrar> =
  createDecorator<IAgentMediaToolsRegistrar>('agentMediaToolsRegistrar');

export interface ISessionReadMediaMode {
  readonly _serviceBrand: undefined;
  readonly merged: boolean;
}

export const ISessionReadMediaMode: ServiceIdentifier<ISessionReadMediaMode> =
  createDecorator<ISessionReadMediaMode>('sessionReadMediaMode');
