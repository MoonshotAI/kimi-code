import { ActivationInvocationContainer } from './marker-row-dom';

export class PluginCommandComponent extends ActivationInvocationContainer {
  constructor(pluginId: string, commandName: string, args?: string) {
    super('Invoked command: ', `/${pluginId}:${commandName}`, args);
  }
}
