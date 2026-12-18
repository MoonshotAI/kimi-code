import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';

import { describe, expect, it } from 'vitest';

import {
  isLegacyTowerToolName,
  migrateTowerToolNames,
  reconcileTowerBaselineTools,
  toTowerToolDescription,
} from '#/features/tower/restoreToolsMigration';

const TOWER_EXEC: Tool = {
  name: 'TowerExec',
  description: 'Tower sandbox',
  parameters: { type: 'object', properties: { code: { type: 'string' } } },
};

function tool(name: string): Tool {
  return { name, description: name, parameters: { type: 'object', properties: {} } };
}

describe('migrateTowerToolNames', () => {
  it.each([
    ['undefined allowlist', undefined, undefined],
    ['already migrated', ['Read', 'TowerExec', 'TowerInit'], undefined],
    ['custom allowlist without tower tools', ['Read', 'Bash', 'mcp__*'], undefined],
    [
      'released-2.9.x allowlist with 12 legacy tower tools',
      ['Read', 'TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerStatus', 'mcp__*'],
      ['Read', 'TowerExec', 'TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerStatus', 'mcp__*'],
    ],
    [
      'released-2.6.x allowlist with early tower tools',
      ['Read', 'TowerInit', 'TowerStatus', 'TowerTeardown', 'mcp__*'],
      ['Read', 'TowerExec', 'TowerInit', 'TowerStatus', 'TowerTeardown', 'mcp__*'],
    ],
  ])('%s', (_label, input, expected) => {
    expect(migrateTowerToolNames(input)).toEqual(expected);
  });
});

describe('reconcileTowerBaselineTools', () => {
  it('returns undefined when there is no frozen baseline or TowerExec is already present without legacy tools', () => {
    expect(reconcileTowerBaselineTools(undefined, TOWER_EXEC)).toBeUndefined();
    expect(reconcileTowerBaselineTools([tool('Read'), TOWER_EXEC], TOWER_EXEC)).toBeUndefined();
  });

  it('replaces legacy tower tools with TowerExec in sorted baseline order', () => {
    expect(
      reconcileTowerBaselineTools([tool('Read'), tool('TowerInit'), tool('TowerSpawn'), tool('mcp__x')], TOWER_EXEC),
    ).toEqual([tool('mcp__x'), tool('Read'), TOWER_EXEC]);
  });

  it('drops legacy tower tools when TowerExec is already present', () => {
    expect(
      reconcileTowerBaselineTools([tool('Read'), tool('TowerInit'), TOWER_EXEC], TOWER_EXEC),
    ).toEqual([tool('Read'), TOWER_EXEC]);
  });

  it('inserts TowerExec in sorted order when the frozen baseline predates enabling the tower flag', () => {
    expect(
      reconcileTowerBaselineTools([tool('Agent'), tool('Read'), tool('Write')], TOWER_EXEC),
    ).toEqual([tool('Agent'), tool('Read'), TOWER_EXEC, tool('Write')]);
  });
});

describe('toTowerToolDescription / isLegacyTowerToolName', () => {
  it('normalizes missing parameter type and only marks deferred tools as deferred', () => {
    expect(
      toTowerToolDescription({
        name: 'TowerExec',
        description: 'desc',
        parameters: { properties: { code: { type: 'string' } } },
        source: 'builtin',
      }),
    ).toEqual({
      name: 'TowerExec',
      description: 'desc',
      parameters: { properties: { code: { type: 'string' } }, type: 'object' },
    });
    expect(isLegacyTowerToolName('TowerInit')).toBe(true);
    expect(isLegacyTowerToolName('TowerComplete')).toBe(true);
    expect(isLegacyTowerToolName('TowerExec')).toBe(false);
  });
});
