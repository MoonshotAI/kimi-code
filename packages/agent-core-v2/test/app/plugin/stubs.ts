import { Event, type Emitter } from '#/_base/event';
import type { IPluginService } from '#/app/plugin/plugin';
import type {
  EnabledPluginSessionStart,
  PluginMutationSummary,
  PluginReloadEvent,
  ReloadSummary,
} from '#/app/plugin/types';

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
    reconcileAvailability: async () => {},
    previewPlugin: async () => ({ skills: [], mcpServers: [] }),
    listPlugins: async () => [],
    installPlugin: async () => ({ id: '' }) as never,
    setPluginEnabled: async () => {},
    setPluginMcpServerEnabled: async () => {},
    removePlugin: async () => {},
    reloadPlugins: async (): Promise<ReloadSummary> => ({ added: [], removed: [], errors: [] }),
    getPluginInfo: async () => {
      throw new Error('getPluginInfo is not used by this stub');
    },
    listPluginCommands: async () => [],
    checkUpdates: async () => [],
    pluginSkillRoots: async () => [],
    managedPluginSkillRoots: () => Promise.resolve([]),
    pluginAgentRoots: async () => [],
    managedPluginAgentRoots: () => Promise.resolve([]),
    enabledSessionStarts: async () => options.sessionStarts,
    enabledSystemPrompts: async () => [],
    enabledMcpServers: async () => ({}),
    enabledManagedMcpServers: () => Promise.resolve({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    enabledManagedHooks: () => Promise.resolve([]),
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => options.enabledPluginIds,
  };
}
