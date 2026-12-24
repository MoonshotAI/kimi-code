import { describe, expect, it } from 'vitest';

import { buildCoordinatorOpeningMessage } from '#/features/project/projectSessionService';
import type { ProjectSnapshot } from '#/features/project/projectTypes';

function snapshot(meta: { name: string; description?: string }, instructions = ''): ProjectSnapshot {
  return {
    meta: {
      version: 2,
      id: 'proj_1',
      name: meta.name,
      description: meta.description ?? '',
      workspacePath: '/tmp/ws/app',
      files: [],
      createdAt: 1,
      updatedAt: 1,
    },
    paths: {} as ProjectSnapshot['paths'],
    instructions,
    memory: [],
    memoryIndexContent: '',
    outputs: [],
    roles: [],
  };
}

const ZH_GREETING = '欢迎来到项目';
const EN_GREETING = 'Welcome to';

describe('buildCoordinatorOpeningMessage', () => {
  it('follows a Chinese app locale for a project with an English name', () => {
    const text = buildCoordinatorOpeningMessage(snapshot({ name: 'Launch Plan', description: 'Ship v2' }), 'zh');
    expect(text.startsWith(`${ZH_GREETING} **Launch Plan**`)).toBe(true);
    expect(text).toContain('「添加角色」');
  });

  it('follows an English app locale for a project with a Chinese name', () => {
    const text = buildCoordinatorOpeningMessage(snapshot({ name: '发布计划', description: '上线第二版' }, '保持简洁'), 'en');
    expect(text.startsWith(`${EN_GREETING} **发布计划**`)).toBe(true);
    expect(text).toContain('**Add role**');
  });

  it('treats regional tags by their language', () => {
    expect(buildCoordinatorOpeningMessage(snapshot({ name: 'Plan' }), 'zh-CN').startsWith(ZH_GREETING)).toBe(true);
    expect(buildCoordinatorOpeningMessage(snapshot({ name: '计划' }), 'en-US').startsWith(EN_GREETING)).toBe(true);
  });

  it('falls back to the project text when the client sends no locale', () => {
    expect(buildCoordinatorOpeningMessage(snapshot({ name: '发布计划' })).startsWith(ZH_GREETING)).toBe(true);
    expect(buildCoordinatorOpeningMessage(snapshot({ name: 'Plan' }, '请用中文回复')).startsWith(ZH_GREETING)).toBe(true);
    expect(buildCoordinatorOpeningMessage(snapshot({ name: 'Launch Plan' })).startsWith(EN_GREETING)).toBe(true);
  });
});
