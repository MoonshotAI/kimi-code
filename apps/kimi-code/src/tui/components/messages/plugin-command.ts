import { InvocationMessageComponent } from './invocation-message';

export class PluginCommandComponent extends InvocationMessageComponent {
  constructor(pluginId: string, commandName: string, args?: string) {
    super('Invoked command: ', `/${pluginId}:${commandName}`, args);
  }
}
