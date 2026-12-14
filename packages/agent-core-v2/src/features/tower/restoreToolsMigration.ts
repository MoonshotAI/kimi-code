import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

import type { ToolInfo } from '#/tool/toolContract';

import { REMOVED_TOWER_TOOL_API, TOWER_EXEC_TOOL_NAME } from './tower';

const EMPTY_PARAMETERS: Record<string, unknown> = { type: 'object', properties: {} };

export function isLegacyTowerToolName(name: string): boolean {
  return Object.hasOwn(REMOVED_TOWER_TOOL_API, name);
}

export function toTowerToolDescription(info: ToolInfo): Tool {
  const parameters = structuredClone(info.parameters ?? EMPTY_PARAMETERS);
  return {
    name: info.name,
    description: info.description,
    parameters:
      parameters['type'] === undefined
        ? { ...parameters, type: 'object', properties: parameters['properties'] ?? {} }
        : parameters,
    ...(info.disclosure === 'deferred' ? { deferred: true as const } : {}),
  };
}

export function migrateTowerToolNames(names: readonly string[] | undefined): readonly string[] | undefined {
  if (names === undefined || names.includes(TOWER_EXEC_TOOL_NAME)) return undefined;
  if (!names.some(isLegacyTowerToolName)) return undefined;
  let inserted = false;
  const migrated: string[] = [];
  for (const name of names) {
    if (!isLegacyTowerToolName(name)) {
      migrated.push(name);
    } else if (!inserted) {
      migrated.push(TOWER_EXEC_TOOL_NAME);
      inserted = true;
    }
  }
  return migrated;
}

export function reconcileTowerBaselineTools(
  settled: readonly Tool[] | undefined,
  towerExec: Tool,
): readonly Tool[] | undefined {
  if (settled === undefined) return undefined;
  const hasLegacy = settled.some((tool) => isLegacyTowerToolName(tool.name));
  const hasExec = settled.some((tool) => tool.name === TOWER_EXEC_TOOL_NAME);
  if (!hasLegacy && hasExec) return undefined;
  if (!hasLegacy) {
    return [...settled, towerExec].toSorted((a, b) => a.name.localeCompare(b.name));
  }
  let inserted = false;
  const reconciled: Tool[] = [];
  for (const tool of settled) {
    if (isLegacyTowerToolName(tool.name)) {
      if (!inserted && !hasExec) {
        reconciled.push(towerExec);
        inserted = true;
      }
    } else {
      reconciled.push(tool);
    }
  }
  return reconciled;
}
