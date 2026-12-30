import {
  IFlagService,
  IPluginService,
  IPluginUiGovernanceService,
  ISessionPluginModeService,
  resumeSessionById,
  type Scope,
  setAgentPluginModes,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';

import { ensureMainAgent } from '../../transport/mainAgent';

export interface PluginModeWireItem {
  key: string;
  plugin_id: string;
  id: string;
  title: string;
  description?: string;
  icon?: string;
  slash_command?: string;
  tools?: string[];
}

export async function listEnabledPluginModesWire(
  core: Scope,
  input: { readonly locale?: string; readonly workspaceId?: string },
): Promise<PluginModeWireItem[]> {
  if (!core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID)) {
    return [];
  }
  const governance = core.accessor.get(IPluginUiGovernanceService);
  await governance.warmCache().catch(() => undefined);
  const plugins = await core.accessor
    .get(IPluginService)
    .listPlugins(input.locale !== undefined ? { locale: input.locale } : undefined);
  const workspaceId = input.workspaceId?.trim() || undefined;
  const modes: PluginModeWireItem[] = [];
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.state !== 'ok' || !plugin.ui?.modes?.length) continue;
    if (
      workspaceId !== undefined &&
      governance.isPluginActiveInWorkspaceSync?.(plugin.id, workspaceId, 'modes') === false
    ) {
      continue;
    }
    for (const m of plugin.ui.modes) {
      modes.push({
        key: `${plugin.id}:${m.id}`,
        plugin_id: plugin.id,
        id: m.id,
        title: m.title,
        ...(m.description !== undefined ? { description: m.description } : {}),
        ...(m.icon !== undefined ? { icon: m.icon } : {}),
        ...(m.slashCommand !== undefined ? { slash_command: m.slashCommand } : {}),
        ...(m.tools !== undefined ? { tools: [...m.tools] } : {}),
      });
    }
  }
  return modes;
}

export async function readSessionPluginModes(
  core: Scope,
  sessionId: string,
): Promise<string[] | undefined> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) return undefined;
  const modeSvc = session.accessor.get(ISessionPluginModeService);
  await modeSvc.ensurePluginsLoaded();
  return [...modeSvc.activeModes];
}

export async function writeSessionPluginModes(
  core: Scope,
  sessionId: string,
  modes: readonly string[],
): Promise<string[] | undefined> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) return undefined;
  const mainAgent = await ensureMainAgent(session);
  const next = await setAgentPluginModes(mainAgent.accessor, modes);
  return [...next];
}
