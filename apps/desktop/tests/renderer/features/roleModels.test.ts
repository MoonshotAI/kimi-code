import { describe, expect, it } from 'vitest';
import type { AppModel, AppThreadModelSwitch } from '../../../src/renderer/core/api';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { switchesByTurn } from '../../../src/renderer/features/projects/modelSwitches';
import { accessKey, isReadOnlyAccess, ROLE_TOOLS, withRoleTool, withServer, withTool } from '../../../src/renderer/features/projects/roleAccess';
import { modelChangeLines, readRoleAccess, readRoleModels, toolChangeLines } from '../../../src/renderer/features/projects/roleChanges';
import { firstOf, newRoleModel, projectModelChoice, thinkingLevels } from '../../../src/renderer/features/projects/roleModels';
import { quotaEnd } from '../../../src/renderer/features/projects/useModelAvailability';

const model = (overrides: Partial<AppModel>): AppModel => ({ id: 'm', provider: 'p', model: 'm', maxContextSize: 1, ...overrides });

describe('role models', () => {
  it('orders the levels from the least thinking to the most', () => {
    expect(thinkingLevels(model({ capabilities: ['thinking'], supportEfforts: ['low', 'high'] }))).toEqual(['off', 'low', 'high']);
    expect(thinkingLevels(model({ capabilities: ['thinking'] }))).toEqual(['off', 'on']);
    expect(thinkingLevels(model({ capabilities: ['always_thinking'] }))).toEqual([]);
    expect(thinkingLevels(model({ capabilities: [] }))).toEqual([]);
  });

  it('gives an added model the levels up to its default', () => {
    expect(newRoleModel(model({ capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }))).toEqual({ model: 'm', from: 'low', to: 'medium' });
    expect(newRoleModel(model({ capabilities: ['thinking'] }))).toEqual({ model: 'm', from: 'off', to: 'on' });
    expect(newRoleModel(model({ capabilities: [] }))).toEqual({ model: 'm' });
  });

  it('reads the single models of a server that has no lists', () => {
    const old = { coordinatorModel: 'a', coordinatorThinking: 'high', defaultThreadModel: 'b', defaultThreadThinking: null };
    expect(projectModelChoice(old, 'coordinatorModels')).toEqual({ entries: [{ model: 'a', from: 'high', to: 'high' }] });
    expect(projectModelChoice(old, 'defaultThreadModels')).toEqual({ entries: [{ model: 'b' }] });
    expect(projectModelChoice({ coordinatorThinking: 'low' }, 'coordinatorModels')).toEqual({ entries: [], level: 'low' });
    expect(projectModelChoice({ ...old, coordinatorModels: [{ model: 'c' }] }, 'coordinatorModels')).toEqual({ entries: [{ model: 'c' }] });
  });

  it('takes the first list that names a model, then the default model', () => {
    const threads = { entries: [] };
    expect(firstOf([threads, { entries: [{ model: 'a', from: 'low', to: 'high' }] }], 'z')).toEqual({ model: 'a', thinking: 'high' });
    expect(firstOf([threads, { entries: [], level: 'low' }], 'z')).toEqual({ model: 'z', thinking: 'low' });
  });

  it('describes a new order, and an emptied list', () => {
    const t = (key: string) => key;
    const [a, b] = [{ model: 'a' }, { model: 'b' }];
    expect(modelChangeLines(t, [a, b], [b, a], [])).toEqual([{ key: 'projects.activity.roleModel.order', name: 'b, a' }]);
    expect(modelChangeLines(t, [a], [], [])).toEqual([{ key: 'projects.activity.roleModel.sameAsProject' }]);
  });

  it('reads recorded changes', () => {
    expect(readRoleModels(undefined)).toEqual([]);
    expect(readRoleModels('kimi-code/k2.5 · low–high\nflash\nopus · max')).toEqual([
      { model: 'kimi-code/k2.5', from: 'low', to: 'high' }, { model: 'flash' }, { model: 'opus', from: 'max', to: 'max' },
    ]);
    expect(readRoleAccess(undefined)).toEqual({ off: [], servers: {}, newServers: true });
    expect(readRoleAccess('off: edit, web\ngithub: all\nold: \nmy_server: read_page, list_pages\nnew servers: none')).toEqual({
      off: ['edit', 'web'], servers: { github: 'all', old: [], my_server: ['read_page', 'list_pages'] }, newServers: false,
    });
    expect(readRoleAccess('off: edit\noff tools: WebSearch, Teleport\nnew servers: all')).toEqual({
      off: ['edit'], offTools: ['WebSearch', 'Teleport'], servers: {}, newServers: true,
    });
  });
});

describe('role access', () => {
  it('keeps chosen tools that the server does not list now', () => {
    expect(withTool(['gone', 'a'], 'b', ['a', 'b', 'c'])).toEqual(['a', 'b', 'gone']);
    expect(withTool(['a'], 'a', ['a', 'b'])).toBe('none');
    expect(withTool(['a'], 'b', ['a', 'b'])).toBe('all');
  });

  it('turns new servers off only with the first limit', () => {
    const limited = { off: [], servers: { a: 'none' as const }, newServers: true };
    expect(withServer(limited, 'b', 'none', ['a', 'b'], false).newServers).toBe(true);
  });

  const everything = { off: [], servers: {}, newServers: true };
  const named = (name: string) => ROLE_TOOLS.find((tool) => tool.name === name)!;

  it('turns single tools off, and stores a group once all its tools are off', () => {
    const noSearch = withRoleTool(everything, named('WebSearch'), false);
    expect(noSearch).toEqual({ off: [], offTools: ['WebSearch'], servers: {}, newServers: true });
    const readOnly = ['Write', 'Edit', 'Bash'].reduce((access, name) => withRoleTool(access, named(name), false), noSearch);
    expect(readOnly).toEqual({ off: ['edit', 'commands'], offTools: ['WebSearch'], servers: {}, newServers: true });
    expect(isReadOnlyAccess(readOnly)).toBe(true);
    expect(withRoleTool({ off: ['edit'], servers: {}, newServers: true }, named('Write'), true)).toEqual({
      off: [], offTools: ['Edit'], servers: {}, newServers: true,
    });
  });

  it('records each tool that changed by its name', () => {
    const t = (key: string) => key;
    const lines = toolChangeLines(t, { off: ['edit'], servers: {}, newServers: true }, { off: [], offTools: ['Edit', 'Bash', 'Teleport'], servers: {}, newServers: true });
    expect(lines).toEqual([
      { key: 'projects.activity.roleTool.on', name: 'Write' },
      { key: 'projects.activity.roleTool.off', name: 'Bash' },
      { key: 'projects.activity.roleTool.off', name: 'Teleport' },
    ]);
    expect(accessKey({ off: [], offTools: ['Write', 'Edit'], servers: {}, newServers: true })).toBe(accessKey({ off: ['edit'], servers: {}, newServers: true }));
  });

  it('counts servers that say what new servers do anyway as no difference', () => {
    expect(accessKey({ off: [], servers: { a: 'all' }, newServers: true })).toBe(accessKey({ off: [], servers: {}, newServers: true }));
  });
});

describe('model switches', () => {
  const turn = (id: string, createdAt?: string): ChatTurn => ({ id, role: 'user', no: 1, text: '', createdAt });
  const item = (at: string): AppThreadModelSwitch => ({ from: 'a', to: 'b', reason: 'failed', at });

  it('belong to the turn that was running, and wait for turns that are not loaded', () => {
    const turns = [turn('t1', '2026-12-24T10:00:00Z'), turn('t2', '2026-12-24T11:00:00Z')];
    const early = item('2026-12-24T09:00:00Z');
    expect([...switchesByTurn(turns, [early, item('2026-12-24T10:30:00Z'), item('2026-12-24T12:00:00Z')], true).keys()]).toEqual(['t1', 't2']);
    expect(switchesByTurn(turns, [early], false).get('t1')).toEqual([early]);
    expect(switchesByTurn(turns, [early], true).size).toBe(0);
  });
});

describe('quota', () => {
  it('ends when the last spent limit resets, unless there is extra usage', () => {
    const usages = { limit5h: { usedRatio: 1, resetAt: '2026-12-24T15:00:00Z' }, limit7d: { usedRatio: 1, resetAt: '2026-12-26T15:00:00Z' } };
    const wallet = { balanceCents: 500, totalCents: 500, monthlyChargeLimitEnabled: false, monthlyChargeLimitCents: 0, monthlyUsedCents: 0, currency: 'USD' };
    expect(quotaEnd({ usages, extraUsage: null })).toEqual({ resetAt: '2026-12-26T15:00:00Z' });
    expect(quotaEnd({ usages, extraUsage: wallet })).toBeUndefined();
    expect(quotaEnd({ usages: { limit5h: { usedRatio: 0.9 } }, extraUsage: null })).toBeUndefined();
  });
});
