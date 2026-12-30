import { Event, type Emitter } from '#/_base/event';
import type { IPluginService } from '#/features/plugin/app/plugin';
import type {
  EnabledPluginSessionStart,
  PluginMutationSummary,
  PluginReloadEvent,
  ReloadSummary,
} from '#/features/plugin/app/types';

interface StubPluginServiceOptions {
  readonly sessionStarts: readonly EnabledPluginSessionStart[];
  readonly reloadEmitter?: Emitter<PluginReloadEvent>;
  readonly mutateEmitter?: Emitter<PluginMutationSummary>;
  readonly enabledPluginIds?: readonly string[] | undefined;
}

export function stubPluginService(options: StubPluginServiceOptions): IPluginService {
  return {
    _serviceBrand: undefined,
    onDidReload: options.reloadEmitter?.event ?? (Event.None as IPluginService['onDidReload']),
    onDidMutate: options.mutateEmitter?.event ?? (Event.None as IPluginService['onDidMutate']),
    withMcpServersSuspended: async (_id, task) => task(),
    listPlugins: async () => [],
    pluginOrigin: () => undefined,
    installPlugin: async () => ({ id: '' }) as never,
    reloadPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async (): Promise<ReloadSummary> => ({ added: [], removed: [], errors: [] }),
    reconcileAvailability: async () => {},
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by this stub');
    },
    previewPlugin: async () => ({ skills: [], mcpServers: [] }),
    listPluginCommands: async () => [],
    checkPluginUpdate: async () => ({}),
    checkUpdates: async () => [],
    pluginSkillRoots: async () => [],
    managedPluginSkillRoots: async () => [],
    pluginAgentRoots: async () => [],
    managedPluginAgentRoots: async () => [],
    enabledSessionStarts: async () => options.sessionStarts,
    enabledSystemPrompts: async () => [],
    enabledMcpServers: async () => ({}),
    enabledManagedMcpServers: async () => ({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    enabledManagedHooks: async () => [],
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => options.enabledPluginIds,
  };
}
