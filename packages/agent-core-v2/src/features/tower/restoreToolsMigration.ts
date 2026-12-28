import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

import type { ToolInfo } from '#/tool/toolContract';

import { REMOVED_TOWER_TOOL_API, TOWER_EXEC_TOOL_NAME } from './tower';

export type TowerToolDescription = Tool & { readonly parameters: Record<string, unknown> };

export function isLegacyTowerToolName(name: string): boolean {
  return Object.hasOwn(REMOVED_TOWER_TOOL_API, name);
}

export function toTowerToolDescription(info: ToolInfo): TowerToolDescription {
  const parameters = structuredClone(info.parameters ?? {});
  return {
    name: info.name,
    description: info.description,
    parameters: {
      ...parameters,
      type: parameters['type'] ?? 'object',
      properties: parameters['properties'] ?? {},
    },
    ...(info.disclosure === 'deferred' ? { deferred: true as const } : {}),
  };
}

export function migrateTowerToolNames(names: readonly string[] | undefined): readonly string[] | undefined {
  if (names === undefined || names.includes(TOWER_EXEC_TOOL_NAME)) return undefined;
  const index = names.findIndex(isLegacyTowerToolName);
  return index < 0 ? undefined : [...names.slice(0, index), TOWER_EXEC_TOOL_NAME, ...names.slice(index)];
}

export function reconcileTowerBaselineTools(
  settled: readonly Tool[] | undefined,
  towerExec: Tool,
): readonly Tool[] | undefined {
  if (settled === undefined) return undefined;
  const kept = settled.filter((tool) => !isLegacyTowerToolName(tool.name));
  const hasExec = kept.some((tool) => tool.name === TOWER_EXEC_TOOL_NAME);
  if (hasExec && kept.length === settled.length) return undefined;
  return (hasExec ? kept : [...kept, towerExec]).toSorted((a, b) => a.name.localeCompare(b.name));
}
