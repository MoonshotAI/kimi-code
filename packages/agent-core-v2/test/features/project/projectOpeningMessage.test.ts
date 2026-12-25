import { describe, expect, it } from 'vitest';

import { buildCoordinatorOpeningMessage } from '#/features/project/projectSessionService';
import type { ProjectSnapshot } from '#/features/project/projectTypes';

function snapshot(meta: { name: string; description?: string }, instructions = ''): ProjectSnapshot {
  return {
    meta: {
      version: 2,
      coordinatorModels: [],
      defaultThreadModels: [],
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
    outcome: [],
    outputs: [],
    roles: [],
  };
}

const ZH_GREETING = '欢迎来到';
const EN_GREETING = 'Welcome to';

describe('buildCoordinatorOpeningMessage', () => {
  it('is three short paragraphs with the name and the folder, whatever else the project has', () => {
    const project = snapshot({ name: 'Launch Plan', description: 'Ship v2' }, 'Keep it brief');
    expect(buildCoordinatorOpeningMessage(project, 'en')).toBe(
      [
        "Welcome to **Launch Plan**. I'm the coordinator of this Tower Project, and I work in `app`.",
        "Tell me what you want done. I'll split the work into sub-sessions that run in parallel. They open at the side, and you can write to one from here by typing @ and its name. Files and instructions you add are shared with every sub-session.",
        'What should we work on first?',
      ].join('\n\n'),
    );
    expect(buildCoordinatorOpeningMessage(project, 'zh')).toBe(
      [
        '欢迎来到 **Launch Plan**。我是这个 Tower 项目的协调者，在 `app` 里工作。',
        '告诉我你想做什么，我会拆成多个并行的子会话。子会话会在旁边打开，你也可以在这里输入 @ 和子会话名称，给它发消息。你添加的文件和指令会共享给所有子会话。',
        '先从哪里开始？',
      ].join('\n\n'),
    );
  });

  it('follows the app language, not the language of the project', () => {
    expect(
      buildCoordinatorOpeningMessage(snapshot({ name: 'Launch Plan' }), 'zh').startsWith(ZH_GREETING),
    ).toBe(true);
    expect(
      buildCoordinatorOpeningMessage(snapshot({ name: '发布计划' }, '保持简洁'), 'en').startsWith(EN_GREETING),
    ).toBe(true);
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
