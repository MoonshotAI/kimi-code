import { t } from '#/tui/i18n';
import { InvocationMessageComponent } from './invocation-message';

export class PluginCommandComponent extends InvocationMessageComponent {
  constructor(pluginId: string, commandName: string, args?: string) {
    super(t({ en: 'Invoked command: ', zh: '已调用命令：' }), `/${pluginId}:${commandName}`, args);
  }
}
